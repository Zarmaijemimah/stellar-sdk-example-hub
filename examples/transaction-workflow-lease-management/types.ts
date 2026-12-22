/**
 * Types for transaction workflow lease management (ISSUE-488).
 * Lease management provides time-limited resource reservations for distributed workflows.
 */

/** Lease lifecycle states */
export type LeaseStatus = 'ACTIVE' | 'RENEWED' | 'EXPIRED' | 'RELEASED' | 'REVOKED';

/** Resource types that can be leased */
export type ResourceType = 'workflow_execution' | 'account_reservation' | 'asset_lock' | 'custom';

/**
 * Core lease record. Grants temporary ownership of a resource to a worker.
 * Changes in ownership produce new generation numbers (fencing tokens).
 */
export interface LeaseRecord {
  /** Unique lease identifier */
  leaseId: string;

  /** Associated workflow identifier */
  workflowId: string;

  /** Resource being leased */
  resourceId: string;

  /** Resource type */
  resourceType: ResourceType;

  /** Current owner (worker/process ID) */
  ownerId: string;

  /** Lease creation timestamp (ISO 8601) */
  createdAt: string;

  /** Lease expiration timestamp (ISO 8601) */
  expiresAt: string;

  /** Last renewal timestamp (ISO 8601) */
  lastRenewedAt?: string;

  /** Monotonically increasing fencing token for ownership changes */
  generation: number;

  /** Current lease status */
  status: LeaseStatus;

  /** Lease duration in milliseconds */
  durationMs: number;

  /** Optional metadata */
  metadata?: Record<string, unknown>;
}

/** Configuration for lease acquisition */
export interface LeaseConfig {
  /** Lease duration in milliseconds */
  durationMs: number;

  /** Auto-renewal enabled */
  autoRenew?: boolean;

  /** Renewal interval as percentage of duration (0-1) */
  renewalThreshold?: number;

  /** Maximum renewal attempts */
  maxRenewals?: number;
}

/** Result of lease acquisition attempt */
export interface LeaseAcquisitionResult {
  /** Whether acquisition succeeded */
  acquired: boolean;

  /** The lease record if acquired */
  lease?: LeaseRecord;

  /** Reason for failure if not acquired */
  reason?: 'already_owned' | 'resource_locked' | 'invalid_config' | 'storage_error';

  /** Current owner if lease is already held */
  currentOwner?: string;

  /** Expiration time of existing lease if held by another owner */
  currentExpiration?: string;
}

/** Result of lease renewal attempt */
export interface LeaseRenewalResult {
  /** Whether renewal succeeded */
  renewed: boolean;

  /** Updated lease record if renewed */
  lease?: LeaseRecord;

  /** Reason for failure */
  reason?: 'not_owner' | 'expired' | 'revoked' | 'not_found' | 'storage_error';

  /** New expiration time if renewed */
  newExpiresAt?: string;
}

/** Result of lease release */
export interface LeaseReleaseResult {
  /** Whether release succeeded */
  released: boolean;

  /** Reason for failure */
  reason?: 'not_owner' | 'not_found' | 'already_released' | 'storage_error';

  /** Final lease status */
  finalStatus?: LeaseStatus;
}

/** Fencing token validation result */
export interface FencingValidationResult {
  /** Whether the token is current */
  valid: boolean;

  /** Expected generation number */
  expectedGeneration: number;

  /** Provided generation number */
  providedGeneration: number;

  /** Reason for rejection */
  reason?: 'stale_token' | 'lease_not_found' | 'lease_expired' | 'wrong_owner';
}

/** Lease recovery evaluation */
export interface LeaseRecoveryEvaluation {
  /** Whether the lease can be recovered */
  recoverable: boolean;

  /** Current lease status */
  currentStatus: LeaseStatus;

  /** Whether the lease has expired */
  expired: boolean;

  /** Time since expiration in milliseconds */
  expiredForMs?: number;

  /** Associated workflow state */
  workflowState?: 'pending' | 'in_progress' | 'uncertain' | 'completed' | 'failed';

  /** Whether transaction reconciliation is required */
  requiresReconciliation: boolean;

  /** Recovery action recommendation */
  recommendedAction:
    | 'acquire_new_lease'
    | 'reconcile_then_acquire'
    | 'manual_intervention'
    | 'no_action_needed';

  /** Explanation of recovery decision */
  explanation: string;
}

/** Resource reservation record */
export interface ResourceReservation {
  /** Reservation identifier */
  reservationId: string;

  /** Associated lease ID */
  leaseId: string;

  /** Resource identifier */
  resourceId: string;

  /** Resource type */
  resourceType: string;

  /** Owner ID (must match lease owner) */
  ownerId: string;

  /** Reservation amount or capacity */
  amount?: number;

  /** Unit of measurement */
  unit?: string;

  /** Creation timestamp */
  createdAt: string;

  /** Expiration timestamp (should match or precede lease expiration) */
  expiresAt: string;

  /** Current fencing token */
  generation: number;

  /** Reservation status */
  status: 'active' | 'released' | 'expired' | 'orphaned';
}

/** Lease audit event */
export interface LeaseAuditEvent {
  /** Event timestamp */
  timestamp: string;

  /** Event type */
  eventType:
    | 'lease_created'
    | 'lease_acquired'
    | 'lease_renewed'
    | 'lease_expired'
    | 'lease_released'
    | 'lease_revoked'
    | 'ownership_changed'
    | 'fencing_rejection'
    | 'recovery_started'
    | 'recovery_completed';

  /** Lease ID */
  leaseId: string;

  /** Workflow ID */
  workflowId: string;

  /** Resource ID */
  resourceId: string;

  /** Owner ID */
  ownerId?: string;

  /** Previous owner ID for ownership changes */
  previousOwnerId?: string;

  /** Generation number */
  generation: number;

  /** Event details */
  details: Record<string, unknown>;
}

/** Lease status report */
export interface LeaseStatusReport {
  /** Report generation time */
  reportTime: string;

  /** Active leases */
  activeLeases: LeaseRecord[];

  /** Expired leases */
  expiredLeases: LeaseRecord[];

  /** Recently released leases */
  releasedLeases: LeaseRecord[];

  /** Orphaned resource reservations */
  orphanedReservations: ResourceReservation[];

  /** Summary statistics */
  summary: {
    totalActive: number;
    totalExpired: number;
    totalReleased: number;
    totalOrphaned: number;
    oldestActiveLease?: string;
    newestActiveLease?: string;
  };
}

/** Storage interface for lease persistence */
export interface LeaseStore {
  /** Save or update a lease */
  save(lease: LeaseRecord): Promise<void>;

  /** Load a lease by ID */
  load(leaseId: string): Promise<LeaseRecord | null>;

  /** Load lease by workflow and resource */
  loadByResource(workflowId: string, resourceId: string): Promise<LeaseRecord | null>;

  /** Atomic compare-and-set operation */
  compareAndSet(
    leaseId: string,
    expectedGeneration: number,
    updatedLease: LeaseRecord
  ): Promise<boolean>;

  /** List all leases */
  listAll(): Promise<LeaseRecord[]>;

  /** List leases by status */
  listByStatus(status: LeaseStatus): Promise<LeaseRecord[]>;

  /** List leases by owner */
  listByOwner(ownerId: string): Promise<LeaseRecord[]>;

  /** Delete a lease */
  delete(leaseId: string): Promise<void>;
}

/** Storage interface for resource reservations */
export interface ReservationStore {
  /** Save or update a reservation */
  save(reservation: ResourceReservation): Promise<void>;

  /** Load a reservation by ID */
  load(reservationId: string): Promise<ResourceReservation | null>;

  /** List reservations by lease */
  listByLease(leaseId: string): Promise<ResourceReservation[]>;

  /** List reservations by status */
  listByStatus(status: ResourceReservation['status']): Promise<ResourceReservation[]>;

  /** Delete a reservation */
  delete(reservationId: string): Promise<void>;

  /** List all reservations */
  listAll(): Promise<ResourceReservation[]>;
}

/** Audit log storage interface */
export interface AuditStore {
  /** Record an audit event */
  record(event: LeaseAuditEvent): Promise<void>;

  /** Query events by lease */
  queryByLease(leaseId: string): Promise<LeaseAuditEvent[]>;

  /** Query events by workflow */
  queryByWorkflow(workflowId: string): Promise<LeaseAuditEvent[]>;

  /** Query events by type */
  queryByType(eventType: LeaseAuditEvent['eventType']): Promise<LeaseAuditEvent[]>;

  /** Query events in time range */
  queryByTimeRange(startTime: string, endTime: string): Promise<LeaseAuditEvent[]>;
}
