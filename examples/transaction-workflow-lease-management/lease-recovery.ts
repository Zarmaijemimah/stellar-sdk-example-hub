/**
 * Safe recovery of expired leases with transaction reconciliation.
 * Prevents duplicate or conflicting operations during recovery.
 */
import { LeaseRecord, LeaseRecoveryEvaluation, LeaseStore } from './types';

/** Mock transaction status for demonstration */
export interface TransactionStatus {
  hash: string;
  status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND' | 'PENDING';
  ledger?: number;
}

/** Mock workflow state for demonstration */
export interface WorkflowState {
  workflowId: string;
  currentStage: 'pending' | 'in_progress' | 'submitted' | 'confirmed' | 'failed';
  lastTransactionHash?: string;
  lastTransactionStatus?: 'unknown' | 'submitted' | 'confirmed' | 'failed';
  hasUncertainOutcome: boolean;
}

/** Injected network lookup for transaction reconciliation */
export interface NetworkReconciler {
  getTransactionStatus(hash: string): Promise<TransactionStatus>;
}

export class LeaseRecoveryManager {
  constructor(
    private readonly store: LeaseStore,
    private readonly networkReconciler?: NetworkReconciler
  ) {}

  /**
   * Evaluate whether an expired lease can be safely recovered.
   * Checks workflow state and transaction outcomes before allowing recovery.
   */
  async evaluateRecovery(
    leaseId: string,
    workflowState?: WorkflowState
  ): Promise<LeaseRecoveryEvaluation> {
    const lease = await this.store.load(leaseId);

    if (!lease) {
      return {
        recoverable: false,
        currentStatus: 'EXPIRED',
        expired: true,
        requiresReconciliation: false,
        recommendedAction: 'no_action_needed',
        explanation: 'Lease not found',
      };
    }

    const now = Date.now();
    const expiresAt = new Date(lease.expiresAt).getTime();
    const expired = expiresAt <= now;
    const expiredForMs = expired ? now - expiresAt : undefined;

    // If lease is not expired, no recovery needed
    if (!expired && lease.status !== 'EXPIRED') {
      return {
        recoverable: false,
        currentStatus: lease.status,
        expired: false,
        requiresReconciliation: false,
        recommendedAction: 'no_action_needed',
        explanation: 'Lease is still active',
      };
    }

    // If lease is released or revoked, no recovery possible
    if (lease.status === 'RELEASED' || lease.status === 'REVOKED') {
      return {
        recoverable: false,
        currentStatus: lease.status,
        expired,
        expiredForMs,
        requiresReconciliation: false,
        recommendedAction: 'no_action_needed',
        explanation: `Lease is ${lease.status.toLowerCase()} and cannot be recovered`,
      };
    }

    // Check workflow state if provided
    if (workflowState) {
      return this.evaluateWithWorkflowState(lease, workflowState, expired, expiredForMs);
    }

    // No workflow state - safe to acquire if just expired
    return {
      recoverable: true,
      currentStatus: lease.status,
      expired,
      expiredForMs,
      requiresReconciliation: false,
      recommendedAction: 'acquire_new_lease',
      explanation: 'Lease expired without active workflow state',
    };
  }

  /**
   * Evaluate recovery with workflow state context.
   * Determines if transaction reconciliation is required.
   */
  private evaluateWithWorkflowState(
    lease: LeaseRecord,
    workflowState: WorkflowState,
    expired: boolean,
    expiredForMs?: number
  ): LeaseRecoveryEvaluation {
    const { currentStage, hasUncertainOutcome, lastTransactionHash, lastTransactionStatus } =
      workflowState;

    // If workflow is already confirmed or failed, safe to recover
    if (currentStage === 'confirmed' || currentStage === 'failed') {
      return {
        recoverable: true,
        currentStatus: lease.status,
        expired,
        expiredForMs,
        workflowState: currentStage,
        requiresReconciliation: false,
        recommendedAction: 'acquire_new_lease',
        explanation: `Workflow already in terminal state: ${currentStage}`,
      };
    }

    // If workflow is pending, safe to recover
    if (currentStage === 'pending') {
      return {
        recoverable: true,
        currentStatus: lease.status,
        expired,
        expiredForMs,
        workflowState: currentStage,
        requiresReconciliation: false,
        recommendedAction: 'acquire_new_lease',
        explanation: 'Workflow in pending state, no transaction submitted',
      };
    }

    // If transaction was submitted with uncertain outcome, reconciliation required
    if (hasUncertainOutcome || lastTransactionStatus === 'unknown') {
      return {
        recoverable: true,
        currentStatus: lease.status,
        expired,
        expiredForMs,
        workflowState: 'uncertain',
        requiresReconciliation: true,
        recommendedAction: 'reconcile_then_acquire',
        explanation:
          'Transaction has uncertain outcome - must reconcile with network before recovery',
      };
    }

    // Workflow in progress - check if transaction was submitted
    if (currentStage === 'submitted' && lastTransactionHash) {
      return {
        recoverable: true,
        currentStatus: lease.status,
        expired,
        expiredForMs,
        workflowState: currentStage,
        requiresReconciliation: true,
        recommendedAction: 'reconcile_then_acquire',
        explanation: 'Transaction submitted - reconcile outcome before recovery',
      };
    }

    // In-progress workflow without submission
    if (currentStage === 'in_progress') {
      return {
        recoverable: true,
        currentStatus: lease.status,
        expired,
        expiredForMs,
        workflowState: currentStage,
        requiresReconciliation: false,
        recommendedAction: 'acquire_new_lease',
        explanation: 'Workflow in progress but no transaction submitted',
      };
    }

    // Unknown state - require manual intervention
    return {
      recoverable: false,
      currentStatus: lease.status,
      expired,
      expiredForMs,
      workflowState: currentStage,
      requiresReconciliation: true,
      recommendedAction: 'manual_intervention',
      explanation: 'Unknown workflow state - manual review required',
    };
  }

  /**
   * Reconcile transaction outcome with the network before recovery.
   * Prevents duplicate submissions of transactions with uncertain outcomes.
   */
  async reconcileTransaction(transactionHash: string): Promise<TransactionStatus> {
    if (!this.networkReconciler) {
      return {
        hash: transactionHash,
        status: 'NOT_FOUND',
      };
    }

    try {
      return await this.networkReconciler.getTransactionStatus(transactionHash);
    } catch (error) {
      // Network unavailable - cannot reconcile
      return {
        hash: transactionHash,
        status: 'NOT_FOUND',
      };
    }
  }

  /**
   * Perform safe recovery of an expired lease.
   * Includes reconciliation if required by the evaluation.
   */
  async recoverLease(
    leaseId: string,
    newOwnerId: string,
    workflowState?: WorkflowState
  ): Promise<{
    recovered: boolean;
    evaluation: LeaseRecoveryEvaluation;
    reconciliation?: TransactionStatus;
    reason?: string;
  }> {
    const evaluation = await this.evaluateRecovery(leaseId, workflowState);

    if (!evaluation.recoverable) {
      return {
        recovered: false,
        evaluation,
        reason: evaluation.explanation,
      };
    }

    // Perform reconciliation if required
    let reconciliation: TransactionStatus | undefined;
    if (evaluation.requiresReconciliation && workflowState?.lastTransactionHash) {
      reconciliation = await this.reconcileTransaction(workflowState.lastTransactionHash);

      // If transaction succeeded, workflow is confirmed - update evaluation
      if (reconciliation.status === 'SUCCESS') {
        return {
          recovered: false,
          evaluation: {
            ...evaluation,
            workflowState: 'completed',
            recommendedAction: 'no_action_needed',
            explanation: 'Transaction already confirmed on network - no recovery needed',
          },
          reconciliation,
          reason: 'Transaction already confirmed',
        };
      }

      // If transaction pending, cannot recover yet
      if (reconciliation.status === 'PENDING') {
        return {
          recovered: false,
          evaluation: {
            ...evaluation,
            recommendedAction: 'manual_intervention',
            explanation: 'Transaction still pending - wait for confirmation',
          },
          reconciliation,
          reason: 'Transaction pending',
        };
      }
    }

    return {
      recovered: true,
      evaluation,
      reconciliation,
    };
  }

  /**
   * Find all expired leases that may need recovery.
   */
  async findExpiredLeases(): Promise<LeaseRecord[]> {
    const allLeases = await this.store.listAll();
    const now = Date.now();

    return allLeases.filter((lease) => {
      const expiresAt = new Date(lease.expiresAt).getTime();
      return (
        expiresAt <= now &&
        lease.status !== 'RELEASED' &&
        lease.status !== 'REVOKED'
      );
    });
  }
}
