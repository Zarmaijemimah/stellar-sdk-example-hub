/**
 * Core lease acquisition and ownership management.
 * Prevents multiple workers from acquiring the same exclusive lease.
 */
import { randomUUID } from 'crypto';
import {
  LeaseAcquisitionResult,
  LeaseConfig,
  LeaseRecord,
  LeaseReleaseResult,
  LeaseStore,
  ResourceType,
} from './types';

export class LeaseManager {
  constructor(private readonly store: LeaseStore) {}

  /**
   * Attempt to acquire an exclusive lease on a resource.
   * Uses atomic operations to prevent race conditions.
   */
  async acquireLease(
    workflowId: string,
    resourceId: string,
    resourceType: ResourceType,
    ownerId: string,
    config: LeaseConfig
  ): Promise<LeaseAcquisitionResult> {
    // Validate configuration
    if (config.durationMs <= 0) {
      return {
        acquired: false,
        reason: 'invalid_config',
      };
    }

    // Check if lease already exists
    const existing = await this.store.loadByResource(workflowId, resourceId);

    if (existing) {
      // Check if existing lease has expired
      const now = Date.now();
      const expiresAt = new Date(existing.expiresAt).getTime();

      if (expiresAt > now && existing.status !== 'EXPIRED' && existing.status !== 'RELEASED') {
        // Lease is still active
        if (existing.ownerId === ownerId) {
          // Same owner - return existing lease
          return {
            acquired: true,
            lease: existing,
          };
        }

        // Different owner holds the lease
        return {
          acquired: false,
          reason: 'already_owned',
          currentOwner: existing.ownerId,
          currentExpiration: existing.expiresAt,
        };
      }

      // Lease has expired - attempt recovery with generation increment
      const newGeneration = existing.generation + 1;
      const newLease: LeaseRecord = {
        ...existing,
        ownerId,
        expiresAt: new Date(now + config.durationMs).toISOString(),
        lastRenewedAt: undefined,
        generation: newGeneration,
        status: 'ACTIVE',
        durationMs: config.durationMs,
      };

      // Attempt atomic update
      const updated = await this.store.compareAndSet(existing.leaseId, existing.generation, newLease);

      if (updated) {
        return {
          acquired: true,
          lease: newLease,
        };
      }

      // Another worker acquired it first
      return {
        acquired: false,
        reason: 'resource_locked',
      };
    }

    // Create new lease
    const now = Date.now();
    const lease: LeaseRecord = {
      leaseId: randomUUID(),
      workflowId,
      resourceId,
      resourceType,
      ownerId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + config.durationMs).toISOString(),
      generation: 1,
      status: 'ACTIVE',
      durationMs: config.durationMs,
      metadata: config,
    };

    try {
      await this.store.save(lease);
      return {
        acquired: true,
        lease,
      };
    } catch (error) {
      return {
        acquired: false,
        reason: 'storage_error',
      };
    }
  }

  /**
   * Release a lease, freeing the resource for other workers.
   * Only the current owner can release the lease.
   */
  async releaseLease(leaseId: string, ownerId: string): Promise<LeaseReleaseResult> {
    const lease = await this.store.load(leaseId);

    if (!lease) {
      return {
        released: false,
        reason: 'not_found',
      };
    }

    if (lease.ownerId !== ownerId) {
      return {
        released: false,
        reason: 'not_owner',
      };
    }

    if (lease.status === 'RELEASED') {
      return {
        released: true,
        finalStatus: 'RELEASED',
      };
    }

    // Update lease status to RELEASED
    const updatedLease: LeaseRecord = {
      ...lease,
      status: 'RELEASED',
    };

    const updated = await this.store.compareAndSet(leaseId, lease.generation, updatedLease);

    if (updated) {
      return {
        released: true,
        finalStatus: 'RELEASED',
      };
    }

    return {
      released: false,
      reason: 'storage_error',
    };
  }

  /**
   * Check if a lease has expired based on current time.
   */
  isExpired(lease: LeaseRecord): boolean {
    const now = Date.now();
    const expiresAt = new Date(lease.expiresAt).getTime();
    return expiresAt <= now;
  }

  /**
   * Mark expired leases in storage.
   * This can be run periodically to update lease status.
   */
  async markExpiredLeases(): Promise<number> {
    const allLeases = await this.store.listAll();
    let markedCount = 0;

    for (const lease of allLeases) {
      if (
        this.isExpired(lease) &&
        lease.status !== 'EXPIRED' &&
        lease.status !== 'RELEASED'
      ) {
        const updatedLease: LeaseRecord = {
          ...lease,
          status: 'EXPIRED',
        };

        const updated = await this.store.compareAndSet(lease.leaseId, lease.generation, updatedLease);
        if (updated) {
          markedCount++;
        }
      }
    }

    return markedCount;
  }

  /**
   * Get current lease for a resource if it exists and is active.
   */
  async getActiveLease(workflowId: string, resourceId: string): Promise<LeaseRecord | null> {
    const lease = await this.store.loadByResource(workflowId, resourceId);
    if (!lease) return null;

    if (this.isExpired(lease) || lease.status === 'EXPIRED' || lease.status === 'RELEASED') {
      return null;
    }

    return lease;
  }
}
