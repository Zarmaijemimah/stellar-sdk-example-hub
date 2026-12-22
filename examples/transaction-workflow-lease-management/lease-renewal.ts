/**
 * Lease renewal allows the current owner to extend an active lease.
 * Prevents stale workers from renewing expired leases.
 */
import { LeaseRecord, LeaseRenewalResult, LeaseStore } from './types';

export class LeaseRenewal {
  constructor(private readonly store: LeaseStore) {}

  /**
   * Renew an active lease, extending its expiration time.
   * Only the current owner can renew, and only before expiration.
   */
  async renewLease(leaseId: string, ownerId: string): Promise<LeaseRenewalResult> {
    const lease = await this.store.load(leaseId);

    if (!lease) {
      return {
        renewed: false,
        reason: 'not_found',
      };
    }

    // Check ownership
    if (lease.ownerId !== ownerId) {
      return {
        renewed: false,
        reason: 'not_owner',
      };
    }

    // Check if lease has been revoked
    if (lease.status === 'REVOKED') {
      return {
        renewed: false,
        reason: 'revoked',
      };
    }

    // Check if lease has expired
    const now = Date.now();
    const expiresAt = new Date(lease.expiresAt).getTime();

    if (expiresAt <= now || lease.status === 'EXPIRED') {
      return {
        renewed: false,
        reason: 'expired',
      };
    }

    // Calculate new expiration time
    const newExpiresAt = new Date(now + lease.durationMs).toISOString();

    // Update lease with renewal
    const updatedLease: LeaseRecord = {
      ...lease,
      expiresAt: newExpiresAt,
      lastRenewedAt: new Date(now).toISOString(),
      status: 'RENEWED',
    };

    // Atomic update
    const updated = await this.store.compareAndSet(leaseId, lease.generation, updatedLease);

    if (!updated) {
      return {
        renewed: false,
        reason: 'storage_error',
      };
    }

    return {
      renewed: true,
      lease: updatedLease,
      newExpiresAt,
    };
  }

  /**
   * Check if a lease should be renewed based on its renewal threshold.
   * Default threshold is 50% of lease duration.
   */
  shouldRenew(lease: LeaseRecord, renewalThreshold: number = 0.5): boolean {
    const now = Date.now();
    const expiresAt = new Date(lease.expiresAt).getTime();
    const createdAt = new Date(lease.lastRenewedAt || lease.createdAt).getTime();

    const totalDuration = expiresAt - createdAt;
    const elapsed = now - createdAt;
    const remainingPercentage = 1 - elapsed / totalDuration;

    return remainingPercentage <= renewalThreshold;
  }

  /**
   * Calculate time until lease expiration in milliseconds.
   */
  timeUntilExpiration(lease: LeaseRecord): number {
    const now = Date.now();
    const expiresAt = new Date(lease.expiresAt).getTime();
    return Math.max(0, expiresAt - now);
  }

  /**
   * Detect if a renewal deadline has been missed.
   * Returns true if lease will expire before next renewal opportunity.
   */
  missedRenewalDeadline(lease: LeaseRecord, renewalIntervalMs: number): boolean {
    const timeRemaining = this.timeUntilExpiration(lease);
    return timeRemaining < renewalIntervalMs;
  }

  /**
   * Calculate recommended renewal interval based on lease duration.
   * Typically renew at 50% of lease lifetime to handle temporary network issues.
   */
  recommendedRenewalInterval(durationMs: number, threshold: number = 0.5): number {
    return Math.floor(durationMs * threshold);
  }
}

/**
 * Automatic renewal manager that can run in the background.
 * Monitors leases and renews them proactively.
 */
export class AutoRenewalManager {
  private intervals = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly renewal: LeaseRenewal,
    private readonly store: LeaseStore
  ) {}

  /**
   * Start auto-renewal for a lease.
   */
  startAutoRenewal(
    leaseId: string,
    ownerId: string,
    renewalThreshold: number = 0.5,
    maxRenewals?: number
  ): void {
    if (this.intervals.has(leaseId)) {
      return; // Already running
    }

    let renewalCount = 0;

    const checkAndRenew = async () => {
      const lease = await this.store.load(leaseId);
      if (!lease) {
        this.stopAutoRenewal(leaseId);
        return;
      }

      if (lease.status === 'EXPIRED' || lease.status === 'RELEASED' || lease.status === 'REVOKED') {
        this.stopAutoRenewal(leaseId);
        return;
      }

      if (maxRenewals !== undefined && renewalCount >= maxRenewals) {
        this.stopAutoRenewal(leaseId);
        return;
      }

      if (this.renewal.shouldRenew(lease, renewalThreshold)) {
        const result = await this.renewal.renewLease(leaseId, ownerId);
        if (result.renewed) {
          renewalCount++;
        } else {
          this.stopAutoRenewal(leaseId);
        }
      }
    };

    // Check every 10% of lease duration or every second, whichever is longer
    this.store.load(leaseId).then((lease) => {
      if (!lease) return;
      const checkInterval = Math.max(1000, Math.floor(lease.durationMs * 0.1));
      const interval = setInterval(() => {
        checkAndRenew().catch(console.error);
      }, checkInterval);
      this.intervals.set(leaseId, interval);
    });
  }

  /**
   * Stop auto-renewal for a lease.
   */
  stopAutoRenewal(leaseId: string): void {
    const interval = this.intervals.get(leaseId);
    if (interval) {
      clearInterval(interval);
      this.intervals.delete(leaseId);
    }
  }

  /**
   * Stop all auto-renewals.
   */
  stopAll(): void {
    for (const [leaseId] of this.intervals) {
      this.stopAutoRenewal(leaseId);
    }
  }
}
