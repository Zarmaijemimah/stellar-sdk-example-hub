/**
 * Transaction Workflow Lease Management Demonstration (ISSUE-488)
 *
 * Demonstrates time-limited resource leases for distributed Stellar transaction workflows.
 * Shows lease acquisition, renewal, expiration, fencing tokens, and safe recovery.
 *
 * Run: npx ts-node examples/transaction-workflow-lease-management/index.ts
 */

import { InMemoryLeaseStore } from './lease-store';
import { LeaseManager } from './lease-manager';
import { LeaseRenewal } from './lease-renewal';
import { LeaseRecoveryManager, WorkflowState } from './lease-recovery';
import { ReservationManager, InMemoryReservationStore } from './reservation-manager';
import { validateFencingToken, executeProtectedWrite } from './fencing-token';
import { AuditLogger, InMemoryAuditStore, generateStatusReport } from './audit-log';
import { LeaseConfig } from './types';

export * from './types';
export * from './lease-store';
export * from './lease-manager';
export * from './lease-renewal';
export * from './lease-recovery';
export * from './reservation-manager';
export * from './fencing-token';
export * from './audit-log';

async function demonstrateLeaseManagement(): Promise<void> {
  console.log('=== Transaction Workflow Lease Management Demo ===\n');

  // Initialize stores
  const leaseStore = new InMemoryLeaseStore();
  const reservationStore = new InMemoryReservationStore();
  const auditStore = new InMemoryAuditStore();

  // Initialize managers
  const leaseManager = new LeaseManager(leaseStore);
  const renewal = new LeaseRenewal(leaseStore);
  const recoveryManager = new LeaseRecoveryManager(leaseStore);
  const reservationManager = new ReservationManager(reservationStore, leaseStore);
  const auditLogger = new AuditLogger(auditStore);

  const workflowId = 'payment-workflow-001';
  const resourceId = 'account-GDEMO';
  const worker1 = 'worker-1';
  const worker2 = 'worker-2';

  const leaseConfig: LeaseConfig = {
    durationMs: 10000, // 10 seconds
    autoRenew: false,
  };

  console.log('Step 1: Worker 1 acquires lease\n');
  const result1 = await leaseManager.acquireLease(
    workflowId,
    resourceId,
    'workflow_execution',
    worker1,
    leaseConfig
  );

  if (result1.acquired && result1.lease) {
    console.log(`✓ Worker 1 acquired lease ${result1.lease.leaseId}`);
    console.log(`  Owner: ${result1.lease.ownerId}`);
    console.log(`  Generation: ${result1.lease.generation}`);
    console.log(`  Expires: ${result1.lease.expiresAt}\n`);
    await auditLogger.recordLeaseAcquired(result1.lease);

    // Create resource reservation
    const reservation = await reservationManager.createReservation(
      result1.lease.leaseId,
      'stellar-account-balance',
      'account_reservation',
      100,
      'XLM'
    );

    if (reservation.success) {
      console.log(`✓ Created reservation ${reservation.reservation!.reservationId}`);
      console.log(`  Amount: ${reservation.reservation!.amount} ${reservation.reservation!.unit}\n`);
    }
  }

  console.log('Step 2: Worker 2 attempts to acquire same lease\n');
  const result2 = await leaseManager.acquireLease(
    workflowId,
    resourceId,
    'workflow_execution',
    worker2,
    leaseConfig
  );

  if (!result2.acquired) {
    console.log(`✗ Worker 2 blocked from acquiring lease`);
    console.log(`  Reason: ${result2.reason}`);
    console.log(`  Current owner: ${result2.currentOwner}`);
    console.log(`  Expires: ${result2.currentExpiration}\n`);
  }

  console.log('Step 3: Worker 1 performs protected write operation\n');
  if (result1.lease) {
    const writeResult = await executeProtectedWrite(
      leaseStore,
      result1.lease.leaseId,
      worker1,
      result1.lease.generation,
      async () => {
        console.log('  → Executing protected workflow operation...');
      }
    );

    if (writeResult.success) {
      console.log('✓ Protected write succeeded\n');
    }
  }

  console.log('Step 4: Worker 1 renews the lease\n');
  if (result1.lease) {
    const renewalResult = await renewal.renewLease(result1.lease.leaseId, worker1);

    if (renewalResult.renewed && renewalResult.lease) {
      console.log('✓ Lease renewed successfully');
      console.log(`  New expiration: ${renewalResult.newExpiresAt}`);
      console.log(`  Status: ${renewalResult.lease.status}\n`);
      await auditLogger.recordLeaseRenewed(renewalResult.lease, renewalResult.newExpiresAt!);
    }
  }

  console.log('Step 5: Simulate worker 1 crash (lease expires)\n');
  console.log('  Waiting for lease expiration...');

  // Fast-forward by modifying the lease expiration
  if (result1.lease) {
    const lease = await leaseStore.load(result1.lease.leaseId);
    if (lease) {
      lease.expiresAt = new Date(Date.now() - 1000).toISOString(); // Expired 1 second ago
      await leaseStore.save(lease);
      await auditLogger.recordLeaseExpired(lease);
      console.log('  ✓ Lease has expired\n');
    }
  }

  console.log('Step 6: Worker 2 evaluates lease recovery\n');
  if (result1.lease) {
    const workflowState: WorkflowState = {
      workflowId,
      currentStage: 'in_progress',
      hasUncertainOutcome: false,
    };

    const evaluation = await recoveryManager.evaluateRecovery(result1.lease.leaseId, workflowState);

    console.log(`  Recoverable: ${evaluation.recoverable}`);
    console.log(`  Expired: ${evaluation.expired}`);
    console.log(`  Expired for: ${evaluation.expiredForMs}ms`);
    console.log(`  Requires reconciliation: ${evaluation.requiresReconciliation}`);
    console.log(`  Recommended action: ${evaluation.recommendedAction}`);
    console.log(`  Explanation: ${evaluation.explanation}\n`);

    if (evaluation.recoverable) {
      console.log('Step 7: Worker 2 acquires expired lease\n');
      await auditLogger.recordRecoveryStarted(
        result1.lease.leaseId,
        workflowId,
        resourceId,
        worker2
      );

      const recoveryResult = await leaseManager.acquireLease(
        workflowId,
        resourceId,
        'workflow_execution',
        worker2,
        leaseConfig
      );

      if (recoveryResult.acquired && recoveryResult.lease) {
        console.log('✓ Worker 2 acquired expired lease');
        console.log(`  New owner: ${recoveryResult.lease.ownerId}`);
        console.log(`  New generation: ${recoveryResult.lease.generation}`);
        console.log(`  Previous generation: ${result1.lease.generation}\n`);
        await auditLogger.recordOwnershipChanged(
          recoveryResult.lease,
          worker1,
          recoveryResult.lease.generation
        );
        await auditLogger.recordRecoveryCompleted(
          recoveryResult.lease,
          worker1,
          evaluation.requiresReconciliation
        );
      }
    }
  }

  console.log('Step 8: Worker 1 (stale) attempts protected write\n');
  if (result1.lease) {
    const staleWriteResult = await executeProtectedWrite(
      leaseStore,
      result1.lease.leaseId,
      worker1,
      result1.lease.generation, // Using old generation
      async () => {
        console.log('  → Attempting protected operation...');
      }
    );

    if (!staleWriteResult.success) {
      console.log('✗ Stale worker write rejected');
      console.log(`  Reason: ${staleWriteResult.reason}\n`);

      const lease = await leaseStore.load(result1.lease.leaseId);
      if (lease) {
        await auditLogger.recordFencingRejection(
          result1.lease.leaseId,
          workflowId,
          resourceId,
          worker1,
          result1.lease.generation,
          lease.generation,
          'stale_token'
        );
      }
    }
  }

  console.log('Step 9: Check for orphaned reservations\n');
  const orphaned = await reservationManager.findOrphanedReservations();
  console.log(`  Found ${orphaned.length} orphaned reservation(s)`);

  if (orphaned.length > 0) {
    const cleanedCount = await reservationManager.cleanupOrphanedReservations();
    console.log(`  Cleaned up ${cleanedCount} orphaned reservation(s)\n`);
  } else {
    console.log();
  }

  console.log('Step 10: Generate status report\n');
  const allLeases = await leaseStore.listAll();
  const allReservations = await reservationStore.listAll();
  const report = generateStatusReport(allLeases, allReservations);

  console.log('Status Report:');
  console.log(`  Report time: ${report.reportTime}`);
  console.log(`  Active leases: ${report.summary.totalActive}`);
  console.log(`  Expired leases: ${report.summary.totalExpired}`);
  console.log(`  Released leases: ${report.summary.totalReleased}`);
  console.log(`  Orphaned reservations: ${report.summary.totalOrphaned}\n`);

  console.log('Step 11: Audit trail\n');
  const auditEvents = auditStore.getAllEvents();
  console.log(`Total audit events: ${auditEvents.length}`);

  for (const event of auditEvents) {
    console.log(`  [${event.timestamp}] ${event.eventType}`);
    console.log(`    Lease: ${event.leaseId}`);
    console.log(`    Owner: ${event.ownerId || 'N/A'}`);
    console.log(`    Generation: ${event.generation}`);
  }

  console.log('\n=== Demo Complete ===');
  console.log('\nKey Takeaways:');
  console.log('  1. Only one worker can hold an exclusive lease at a time');
  console.log('  2. Leases expire automatically and can be recovered');
  console.log('  3. Fencing tokens prevent stale workers from modifying state');
  console.log('  4. Resource reservations are tied to lease ownership');
  console.log('  5. Orphaned reservations are detected and cleaned up');
  console.log('  6. All lease operations are auditable');
  console.log(
    '  7. Lease management is application-level coordination, not Stellar protocol functionality'
  );
}

if (require.main === module) {
  demonstrateLeaseManagement().catch((error) => {
    console.error('Demo failed:', error);
    process.exit(1);
  });
}
