/**
 * Audit logging for lease lifecycle events.
 * Provides traceability and observability for lease operations.
 */
import { LeaseAuditEvent, AuditStore, LeaseStatusReport, LeaseRecord, ResourceReservation } from './types';

export class AuditLogger {
  constructor(private readonly store: AuditStore) {}

  async recordLeaseCreated(lease: LeaseRecord): Promise<void> {
    await this.store.record({
      timestamp: new Date().toISOString(),
      eventType: 'lease_created',
      leaseId: lease.leaseId,
      workflowId: lease.workflowId,
      resourceId: lease.resourceId,
      ownerId: lease.ownerId,
      generation: lease.generation,
      details: {
        resourceType: lease.resourceType,
        durationMs: lease.durationMs,
        expiresAt: lease.expiresAt,
      },
    });
  }

  async recordLeaseAcquired(lease: LeaseRecord, previousOwnerId?: string): Promise<void> {
    await this.store.record({
      timestamp: new Date().toISOString(),
      eventType: 'lease_acquired',
      leaseId: lease.leaseId,
      workflowId: lease.workflowId,
      resourceId: lease.resourceId,
      ownerId: lease.ownerId,
      previousOwnerId,
      generation: lease.generation,
      details: {
        expiresAt: lease.expiresAt,
        wasRecovered: previousOwnerId !== undefined,
      },
    });
  }

  async recordLeaseRenewed(lease: LeaseRecord, newExpiresAt: string): Promise<void> {
    await this.store.record({
      timestamp: new Date().toISOString(),
      eventType: 'lease_renewed',
      leaseId: lease.leaseId,
      workflowId: lease.workflowId,
      resourceId: lease.resourceId,
      ownerId: lease.ownerId,
      generation: lease.generation,
      details: {
        previousExpiresAt: lease.expiresAt,
        newExpiresAt,
        renewedAt: lease.lastRenewedAt,
      },
    });
  }

  async recordLeaseExpired(lease: LeaseRecord): Promise<void> {
    await this.store.record({
      timestamp: new Date().toISOString(),
      eventType: 'lease_expired',
      leaseId: lease.leaseId,
      workflowId: lease.workflowId,
      resourceId: lease.resourceId,
      ownerId: lease.ownerId,
      generation: lease.generation,
      details: {
        expiresAt: lease.expiresAt,
        expiredAt: new Date().toISOString(),
      },
    });
  }

  async recordLeaseReleased(lease: LeaseRecord): Promise<void> {
    await this.store.record({
      timestamp: new Date().toISOString(),
      eventType: 'lease_released',
      leaseId: lease.leaseId,
      workflowId: lease.workflowId,
      resourceId: lease.resourceId,
      ownerId: lease.ownerId,
      generation: lease.generation,
      details: {
        releasedAt: new Date().toISOString(),
      },
    });
  }

  async recordOwnershipChanged(
    lease: LeaseRecord,
    previousOwnerId: string,
    newGeneration: number
  ): Promise<void> {
    await this.store.record({
      timestamp: new Date().toISOString(),
      eventType: 'ownership_changed',
      leaseId: lease.leaseId,
      workflowId: lease.workflowId,
      resourceId: lease.resourceId,
      ownerId: lease.ownerId,
      previousOwnerId,
      generation: newGeneration,
      details: {
        previousGeneration: lease.generation,
        newGeneration,
      },
    });
  }

  async recordFencingRejection(
    leaseId: string,
    workflowId: string,
    resourceId: string,
    ownerId: string,
    providedGeneration: number,
    expectedGeneration: number,
    reason: string
  ): Promise<void> {
    await this.store.record({
      timestamp: new Date().toISOString(),
      eventType: 'fencing_rejection',
      leaseId,
      workflowId,
      resourceId,
      ownerId,
      generation: expectedGeneration,
      details: {
        providedGeneration,
        expectedGeneration,
        reason,
      },
    });
  }

  async recordRecoveryStarted(
    leaseId: string,
    workflowId: string,
    resourceId: string,
    newOwnerId: string
  ): Promise<void> {
    await this.store.record({
      timestamp: new Date().toISOString(),
      eventType: 'recovery_started',
      leaseId,
      workflowId,
      resourceId,
      ownerId: newOwnerId,
      generation: 0, // Will be updated after acquisition
      details: {
        recoveryInitiatedBy: newOwnerId,
      },
    });
  }

  async recordRecoveryCompleted(
    lease: LeaseRecord,
    previousOwnerId: string,
    reconciliationRequired: boolean
  ): Promise<void> {
    await this.store.record({
      timestamp: new Date().toISOString(),
      eventType: 'recovery_completed',
      leaseId: lease.leaseId,
      workflowId: lease.workflowId,
      resourceId: lease.resourceId,
      ownerId: lease.ownerId,
      previousOwnerId,
      generation: lease.generation,
      details: {
        reconciliationRequired,
        newGeneration: lease.generation,
      },
    });
  }
}

/** In-memory audit store implementation */
export class InMemoryAuditStore implements AuditStore {
  private events: LeaseAuditEvent[] = [];

  async record(event: LeaseAuditEvent): Promise<void> {
    this.events.push({ ...event });
  }

  async queryByLease(leaseId: string): Promise<LeaseAuditEvent[]> {
    return this.events.filter((e) => e.leaseId === leaseId).map((e) => ({ ...e }));
  }

  async queryByWorkflow(workflowId: string): Promise<LeaseAuditEvent[]> {
    return this.events.filter((e) => e.workflowId === workflowId).map((e) => ({ ...e }));
  }

  async queryByType(eventType: LeaseAuditEvent['eventType']): Promise<LeaseAuditEvent[]> {
    return this.events.filter((e) => e.eventType === eventType).map((e) => ({ ...e }));
  }

  async queryByTimeRange(startTime: string, endTime: string): Promise<LeaseAuditEvent[]> {
    const start = new Date(startTime).getTime();
    const end = new Date(endTime).getTime();

    return this.events
      .filter((e) => {
        const timestamp = new Date(e.timestamp).getTime();
        return timestamp >= start && timestamp <= end;
      })
      .map((e) => ({ ...e }));
  }

  clear(): void {
    this.events = [];
  }

  getAllEvents(): LeaseAuditEvent[] {
    return [...this.events];
  }
}

/**
 * Generate a comprehensive status report of the lease system.
 */
export function generateStatusReport(
  leases: LeaseRecord[],
  reservations: ResourceReservation[]
): LeaseStatusReport {
  const now = Date.now();

  const activeLeases = leases.filter((l) => {
    const expiresAt = new Date(l.expiresAt).getTime();
    return expiresAt > now && l.status !== 'EXPIRED' && l.status !== 'RELEASED' && l.status !== 'REVOKED';
  });

  const expiredLeases = leases.filter((l) => {
    const expiresAt = new Date(l.expiresAt).getTime();
    return expiresAt <= now || l.status === 'EXPIRED';
  });

  const releasedLeases = leases.filter((l) => l.status === 'RELEASED');

  const orphanedReservations = reservations.filter((r) => r.status === 'orphaned');

  const activeTimes = activeLeases.map((l) => new Date(l.createdAt).getTime());
  const oldestActive = activeTimes.length > 0 ? new Date(Math.min(...activeTimes)).toISOString() : undefined;
  const newestActive = activeTimes.length > 0 ? new Date(Math.max(...activeTimes)).toISOString() : undefined;

  return {
    reportTime: new Date(now).toISOString(),
    activeLeases,
    expiredLeases,
    releasedLeases,
    orphanedReservations,
    summary: {
      totalActive: activeLeases.length,
      totalExpired: expiredLeases.length,
      totalReleased: releasedLeases.length,
      totalOrphaned: orphanedReservations.length,
      oldestActiveLease: oldestActive,
      newestActiveLease: newestActive,
    },
  };
}
