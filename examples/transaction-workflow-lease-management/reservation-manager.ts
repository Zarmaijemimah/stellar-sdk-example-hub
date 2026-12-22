/**
 * Resource reservation management tied to lease ownership.
 * Prevents stale workers from releasing resources owned by new leases.
 */
import { randomUUID } from 'crypto';
import { ResourceReservation, ReservationStore, LeaseStore, LeaseRecord } from './types';

export class ReservationManager {
  constructor(
    private readonly reservationStore: ReservationStore,
    private readonly leaseStore: LeaseStore
  ) {}

  /**
   * Create a resource reservation associated with a lease.
   * Reservation lifetime is tied to lease ownership.
   */
  async createReservation(
    leaseId: string,
    resourceId: string,
    resourceType: string,
    amount?: number,
    unit?: string
  ): Promise<{ success: boolean; reservation?: ResourceReservation; reason?: string }> {
    const lease = await this.leaseStore.load(leaseId);

    if (!lease) {
      return {
        success: false,
        reason: 'Lease not found',
      };
    }

    if (lease.status === 'EXPIRED' || lease.status === 'RELEASED' || lease.status === 'REVOKED') {
      return {
        success: false,
        reason: `Lease is ${lease.status.toLowerCase()}`,
      };
    }

    const now = Date.now();
    const expiresAt = new Date(lease.expiresAt).getTime();

    if (expiresAt <= now) {
      return {
        success: false,
        reason: 'Lease has expired',
      };
    }

    const reservation: ResourceReservation = {
      reservationId: randomUUID(),
      leaseId,
      resourceId,
      resourceType,
      ownerId: lease.ownerId,
      amount,
      unit,
      createdAt: new Date(now).toISOString(),
      expiresAt: lease.expiresAt,
      generation: lease.generation,
      status: 'active',
    };

    try {
      await this.reservationStore.save(reservation);
      return {
        success: true,
        reservation,
      };
    } catch (error) {
      return {
        success: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Release a reservation.
   * Only the current lease owner with matching generation can release.
   */
  async releaseReservation(
    reservationId: string,
    ownerId: string,
    generation: number
  ): Promise<{ success: boolean; reason?: string }> {
    const reservation = await this.reservationStore.load(reservationId);

    if (!reservation) {
      return {
        success: false,
        reason: 'Reservation not found',
      };
    }

    if (reservation.status === 'released') {
      return {
        success: true, // Already released - idempotent
      };
    }

    // Check ownership
    if (reservation.ownerId !== ownerId) {
      return {
        success: false,
        reason: 'Not the reservation owner',
      };
    }

    // Check generation (fencing token)
    if (reservation.generation !== generation) {
      return {
        success: false,
        reason: `Generation mismatch: expected ${reservation.generation}, got ${generation}`,
      };
    }

    // Verify lease still exists and matches
    const lease = await this.leaseStore.load(reservation.leaseId);
    if (lease && lease.generation > generation) {
      return {
        success: false,
        reason: 'Lease ownership has changed - stale worker cannot release',
      };
    }

    // Release the reservation
    const updatedReservation: ResourceReservation = {
      ...reservation,
      status: 'released',
    };

    try {
      await this.reservationStore.save(updatedReservation);
      return {
        success: true,
      };
    } catch (error) {
      return {
        success: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Find orphaned reservations where the lease has expired or changed ownership.
   */
  async findOrphanedReservations(): Promise<ResourceReservation[]> {
    const allReservations = await this.reservationStore.listAll();
    const orphaned: ResourceReservation[] = [];
    const now = Date.now();

    for (const reservation of allReservations) {
      if (reservation.status !== 'active') {
        continue;
      }

      // Check if reservation has expired
      const expiresAt = new Date(reservation.expiresAt).getTime();
      if (expiresAt <= now) {
        orphaned.push(reservation);
        continue;
      }

      // Check if associated lease exists
      const lease = await this.leaseStore.load(reservation.leaseId);
      if (!lease) {
        orphaned.push(reservation);
        continue;
      }

      // Check if lease generation has changed (ownership transferred)
      if (lease.generation !== reservation.generation) {
        orphaned.push(reservation);
        continue;
      }

      // Check if lease owner changed
      if (lease.ownerId !== reservation.ownerId) {
        orphaned.push(reservation);
        continue;
      }

      // Check if lease is no longer active
      if (lease.status === 'EXPIRED' || lease.status === 'RELEASED' || lease.status === 'REVOKED') {
        orphaned.push(reservation);
        continue;
      }
    }

    return orphaned;
  }

  /**
   * Clean up orphaned reservations.
   * Marks them as orphaned rather than deleting to preserve audit trail.
   */
  async cleanupOrphanedReservations(): Promise<number> {
    const orphaned = await this.findOrphanedReservations();
    let cleanedCount = 0;

    for (const reservation of orphaned) {
      const updated: ResourceReservation = {
        ...reservation,
        status: 'orphaned',
      };

      try {
        await this.reservationStore.save(updated);
        cleanedCount++;
      } catch (error) {
        console.error(`Failed to cleanup reservation ${reservation.reservationId}:`, error);
      }
    }

    return cleanedCount;
  }

  /**
   * Release all reservations associated with a lease.
   * Used when a workflow completes successfully.
   */
  async releaseLeaseReservations(
    leaseId: string,
    ownerId: string,
    generation: number
  ): Promise<{ released: number; failed: number }> {
    const reservations = await this.reservationStore.listByLease(leaseId);
    let released = 0;
    let failed = 0;

    for (const reservation of reservations) {
      if (reservation.status !== 'active') {
        continue;
      }

      const result = await this.releaseReservation(reservation.reservationId, ownerId, generation);
      if (result.success) {
        released++;
      } else {
        failed++;
      }
    }

    return { released, failed };
  }

  /**
   * Check if a reservation is still valid.
   */
  async isReservationValid(reservationId: string): Promise<boolean> {
    const reservation = await this.reservationStore.load(reservationId);
    if (!reservation || reservation.status !== 'active') {
      return false;
    }

    const now = Date.now();
    const expiresAt = new Date(reservation.expiresAt).getTime();
    if (expiresAt <= now) {
      return false;
    }

    const lease = await this.leaseStore.load(reservation.leaseId);
    if (!lease) {
      return false;
    }

    return (
      lease.generation === reservation.generation &&
      lease.ownerId === reservation.ownerId &&
      lease.status !== 'EXPIRED' &&
      lease.status !== 'RELEASED' &&
      lease.status !== 'REVOKED'
    );
  }
}

/** In-memory reservation store implementation */
export class InMemoryReservationStore implements ReservationStore {
  private reservations = new Map<string, ResourceReservation>();
  private leaseIndex = new Map<string, Set<string>>();

  async save(reservation: ResourceReservation): Promise<void> {
    this.reservations.set(reservation.reservationId, { ...reservation });

    if (!this.leaseIndex.has(reservation.leaseId)) {
      this.leaseIndex.set(reservation.leaseId, new Set());
    }
    this.leaseIndex.get(reservation.leaseId)!.add(reservation.reservationId);
  }

  async load(reservationId: string): Promise<ResourceReservation | null> {
    const reservation = this.reservations.get(reservationId);
    return reservation ? { ...reservation } : null;
  }

  async listByLease(leaseId: string): Promise<ResourceReservation[]> {
    const ids = this.leaseIndex.get(leaseId) || new Set();
    const reservations: ResourceReservation[] = [];

    for (const id of ids) {
      const reservation = this.reservations.get(id);
      if (reservation) {
        reservations.push({ ...reservation });
      }
    }

    return reservations;
  }

  async listByStatus(status: ResourceReservation['status']): Promise<ResourceReservation[]> {
    return Array.from(this.reservations.values())
      .filter((r) => r.status === status)
      .map((r) => ({ ...r }));
  }

  async delete(reservationId: string): Promise<void> {
    const reservation = this.reservations.get(reservationId);
    if (reservation) {
      const leaseSet = this.leaseIndex.get(reservation.leaseId);
      if (leaseSet) {
        leaseSet.delete(reservationId);
      }
    }
    this.reservations.delete(reservationId);
  }

  async listAll(): Promise<ResourceReservation[]> {
    return Array.from(this.reservations.values()).map((r) => ({ ...r }));
  }

  clear(): void {
    this.reservations.clear();
    this.leaseIndex.clear();
  }
}
