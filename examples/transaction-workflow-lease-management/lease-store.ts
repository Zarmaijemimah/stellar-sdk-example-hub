/**
 * In-memory lease storage with atomic operations.
 * For production use, replace with a database that supports atomic compare-and-set.
 */
import { LeaseRecord, LeaseStatus, LeaseStore } from './types';

export class InMemoryLeaseStore implements LeaseStore {
  private leases = new Map<string, LeaseRecord>();
  private resourceIndex = new Map<string, string>(); // resourceKey -> leaseId

  async save(lease: LeaseRecord): Promise<void> {
    this.leases.set(lease.leaseId, { ...lease });
    const resourceKey = this.makeResourceKey(lease.workflowId, lease.resourceId);
    this.resourceIndex.set(resourceKey, lease.leaseId);
  }

  async load(leaseId: string): Promise<LeaseRecord | null> {
    const lease = this.leases.get(leaseId);
    return lease ? { ...lease } : null;
  }

  async loadByResource(workflowId: string, resourceId: string): Promise<LeaseRecord | null> {
    const resourceKey = this.makeResourceKey(workflowId, resourceId);
    const leaseId = this.resourceIndex.get(resourceKey);
    if (!leaseId) return null;
    return this.load(leaseId);
  }

  /**
   * Atomic compare-and-set: only updates if current generation matches expected.
   * This is the critical operation for preventing race conditions.
   */
  async compareAndSet(
    leaseId: string,
    expectedGeneration: number,
    updatedLease: LeaseRecord
  ): Promise<boolean> {
    const current = this.leases.get(leaseId);
    if (!current) return false;
    if (current.generation !== expectedGeneration) return false;

    this.leases.set(leaseId, { ...updatedLease });
    const resourceKey = this.makeResourceKey(updatedLease.workflowId, updatedLease.resourceId);
    this.resourceIndex.set(resourceKey, leaseId);
    return true;
  }

  async listAll(): Promise<LeaseRecord[]> {
    return Array.from(this.leases.values()).map((l) => ({ ...l }));
  }

  async listByStatus(status: LeaseStatus): Promise<LeaseRecord[]> {
    return Array.from(this.leases.values())
      .filter((l) => l.status === status)
      .map((l) => ({ ...l }));
  }

  async listByOwner(ownerId: string): Promise<LeaseRecord[]> {
    return Array.from(this.leases.values())
      .filter((l) => l.ownerId === ownerId)
      .map((l) => ({ ...l }));
  }

  async delete(leaseId: string): Promise<void> {
    const lease = this.leases.get(leaseId);
    if (lease) {
      const resourceKey = this.makeResourceKey(lease.workflowId, lease.resourceId);
      this.resourceIndex.delete(resourceKey);
    }
    this.leases.delete(leaseId);
  }

  private makeResourceKey(workflowId: string, resourceId: string): string {
    return `${workflowId}:${resourceId}`;
  }

  /** Test helper: clear all data */
  clear(): void {
    this.leases.clear();
    this.resourceIndex.clear();
  }
}
