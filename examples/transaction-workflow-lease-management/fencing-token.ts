/**
 * Fencing token validation protects against stale workers after lease expiration.
 * Workers must present the current generation number to modify protected state.
 */
import { FencingValidationResult, LeaseRecord, LeaseStore } from './types';

/**
 * Validate that a worker holds the current fencing token for a lease.
 * Stale workers with outdated tokens are rejected.
 */
export async function validateFencingToken(
  store: LeaseStore,
  leaseId: string,
  ownerId: string,
  generation: number
): Promise<FencingValidationResult> {
  const lease = await store.load(leaseId);

  if (!lease) {
    return {
      valid: false,
      expectedGeneration: -1,
      providedGeneration: generation,
      reason: 'lease_not_found',
    };
  }

  // Check if lease has expired
  if (lease.status === 'EXPIRED' || new Date(lease.expiresAt).getTime() < Date.now()) {
    return {
      valid: false,
      expectedGeneration: lease.generation,
      providedGeneration: generation,
      reason: 'lease_expired',
    };
  }

  // Check ownership
  if (lease.ownerId !== ownerId) {
    return {
      valid: false,
      expectedGeneration: lease.generation,
      providedGeneration: generation,
      reason: 'wrong_owner',
    };
  }

  // Check generation number
  if (lease.generation !== generation) {
    return {
      valid: false,
      expectedGeneration: lease.generation,
      providedGeneration: generation,
      reason: 'stale_token',
    };
  }

  return {
    valid: true,
    expectedGeneration: lease.generation,
    providedGeneration: generation,
  };
}

/**
 * Generate the next fencing token (generation number).
 * Called when ownership changes or lease is recovered.
 */
export function nextGeneration(currentLease: LeaseRecord): number {
  return currentLease.generation + 1;
}

/**
 * Reject write operations from workers with stale tokens.
 * This demonstrates how to protect workflow state modifications.
 */
export async function executeProtectedWrite(
  store: LeaseStore,
  leaseId: string,
  ownerId: string,
  generation: number,
  writeOperation: () => Promise<void>
): Promise<{ success: boolean; reason?: string }> {
  const validation = await validateFencingToken(store, leaseId, ownerId, generation);

  if (!validation.valid) {
    return {
      success: false,
      reason: `Fencing token validation failed: ${validation.reason}. Expected generation ${validation.expectedGeneration}, got ${validation.providedGeneration}`,
    };
  }

  try {
    await writeOperation();
    return { success: true };
  } catch (error) {
    return {
      success: false,
      reason: `Write operation failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Check if a lease is still valid for a given owner and generation.
 * Used before expensive operations to fail fast.
 */
export async function isLeaseValid(
  store: LeaseStore,
  leaseId: string,
  ownerId: string,
  generation: number
): Promise<boolean> {
  const validation = await validateFencingToken(store, leaseId, ownerId, generation);
  return validation.valid;
}
