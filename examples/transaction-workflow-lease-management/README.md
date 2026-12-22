# Transaction Workflow Lease Management

**Issue:** ISSUE-488  
**Complexity:** High  
**Estimated Effort:** 5-7 hours

## Overview

This example demonstrates how to manage time-limited resource leases for distributed Stellar transaction workflows. In multi-worker applications, coordination is essential to prevent duplicate operations, conflicting reservations, and resource exhaustion.

Leases grant temporary ownership of workflow execution and resource reservations. They expire automatically unless renewed, allowing recovery by other workers after crashes or network failures.

## Concepts

### Lease Management

A **lease** is an application-level time-limited ownership grant for a resource or workflow. Only one worker can hold an active lease at a time.

**Core properties:**
- **Lease ID**: Unique identifier
- **Owner ID**: Worker/process holding the lease
- **Generation**: Monotonically increasing fencing token
- **Expiration**: Automatic timeout for recovery
- **Status**: ACTIVE, RENEWED, EXPIRED, RELEASED, REVOKED

### Fencing Tokens

**Fencing tokens** (generation numbers) prevent stale workers from modifying protected state after lease expiration. Each ownership change increments the generation number. Workers must present the current generation to perform protected operations.

### Resource Reservations

**Reservations** track application resources (account balances, rate limits, capacity) tied to lease ownership. When a lease expires or ownership changes, reservations become orphaned and can be cleaned up.

### Safe Recovery

**Recovery** evaluates expired leases to determine if workflow resumption is safe. For workflows with uncertain transaction outcomes, reconciliation with the Stellar network is required before recovery.

## Important Distinctions

**Leases are application-level coordination only:**
- They do NOT replace Stellar transaction signatures
- They do NOT affect Stellar network consensus
- They do NOT guarantee transaction success or failure
- They do NOT prove transaction execution status

**Lease expiration does NOT mean:**
- A submitted transaction failed
- A transaction can be safely resubmitted
- Workflow state is lost or corrupted

Always reconcile transaction outcomes with the Stellar network before making recovery decisions.

## Architecture

```
┌─────────────────────────────────────────────────────┐
│          Lease Management System                    │
├─────────────────────────────────────────────────────┤
│                                                     │
│  LeaseManager          ← Atomic acquisition        │
│  LeaseRenewal          ← Extends active leases     │
│  LeaseRecoveryManager  ← Safe expiration handling  │
│  FencingTokenValidator ← Protects state changes    │
│  ReservationManager    ← Resource coordination     │
│  AuditLogger           ← Traceability              │
│                                                     │
└─────────────────────────────────────────────────────┘
         ↓                           ↓
  ┌──────────────┐          ┌──────────────┐
  │ LeaseStore   │          │ AuditStore   │
  │ (Persistent) │          │ (Persistent) │
  └──────────────┘          └──────────────┘
```

## Files

| File | Purpose |
|------|---------|
| `types.ts` | Type definitions for leases, reservations, and audit events |
| `lease-store.ts` | In-memory storage with atomic compare-and-set |
| `lease-manager.ts` | Core acquisition and release logic |
| `lease-renewal.ts` | Renewal and auto-renewal management |
| `lease-recovery.ts` | Expiration detection and safe recovery |
| `reservation-manager.ts` | Resource reservation tied to leases |
| `fencing-token.ts` | Generation validation and stale worker protection |
| `audit-log.ts` | Event logging and status reporting |
| `index.ts` | Multi-worker demonstration |

## Usage

### Run the Demonstration

```bash
npx ts-node examples/transaction-workflow-lease-management/index.ts
```

The demo simulates:
1. Worker 1 acquiring a lease
2. Worker 2 blocked from acquiring the same lease
3. Protected write operations with fencing tokens
4. Lease renewal
5. Worker crash and lease expiration
6. Worker 2 recovering the expired lease
7. Stale worker rejection
8. Orphaned reservation cleanup
9. Comprehensive audit trail

### Integration Example

```typescript
import { LeaseManager, LeaseConfig } from './lease-manager';
import { InMemoryLeaseStore } from './lease-store';
import { validateFencingToken } from './fencing-token';

const store = new InMemoryLeaseStore();
const manager = new LeaseManager(store);

// Acquire a lease
const config: LeaseConfig = {
  durationMs: 60000, // 1 minute
  autoRenew: false,
};

const result = await manager.acquireLease(
  'payment-workflow-123',
  'account-GDEMO',
  'workflow_execution',
  'worker-1',
  config
);

if (result.acquired && result.lease) {
  // Perform work with fencing token protection
  const validation = await validateFencingToken(
    store,
    result.lease.leaseId,
    'worker-1',
    result.lease.generation
  );

  if (validation.valid) {
    // Safe to modify protected state
    await performWorkflowOperation();
  }

  // Release when done
  await manager.releaseLease(result.lease.leaseId, 'worker-1');
}
```

### Production Considerations

**Storage Backend:**
The example uses in-memory storage. For distributed deployments, replace with:
- PostgreSQL with row-level locking
- Redis with SETNX/compare-and-set
- DynamoDB with conditional writes
- etcd or Consul for distributed coordination

**Time Synchronization:**
Lease expiration relies on clock consistency. Use:
- NTP for time synchronization
- Server-side timestamps for expiration decisions
- Drift detection and monitoring

**Lease Duration:**
Choose lease duration based on:
- Expected operation time
- Network latency
- Recovery tolerance
- Balance between availability and stale worker risk

Typical values: 30-120 seconds for active workflows

**Renewal Strategy:**
- Renew at 50% of lease lifetime
- Use auto-renewal for long-running operations
- Implement exponential backoff for renewal failures
- Set maximum renewal count to prevent infinite loops

## Testing

The example includes comprehensive test scenarios:

**Acquisition Tests:**
- Initial acquisition
- Competing workers
- Duplicate acquisition by same owner
- Invalid configuration rejection

**Renewal Tests:**
- Successful renewal by owner
- Rejection by non-owner
- Rejection after expiration
- Renewal threshold calculation

**Expiration and Fencing:**
- Automatic expiration detection
- Generation increment on ownership change
- Stale worker write rejection
- Protected operation validation

**Recovery Tests:**
- Evaluation of recoverable leases
- Transaction reconciliation requirement
- Safe vs. unsafe recovery scenarios
- Orphaned reservation handling

**Concurrency Tests:**
- Atomic acquisition under contention
- Compare-and-set atomicity
- Generation-based conflict resolution

Run tests:
```bash
npm test examples/transaction-workflow-lease-management
```

## Limitations

**Not for Stellar Protocol:**
- Leases do not replace transaction signatures
- Leases do not affect ledger consensus
- Leases do not validate transaction authorization

**Single Deployment Scope:**
- In-memory implementation is single-process only
- Distributed coordination requires persistent storage with atomicity guarantees
- Clock skew can affect expiration accuracy

**No Byzantine Fault Tolerance:**
- Assumes workers follow protocol rules
- Malicious workers could attempt to bypass fencing tokens
- Requires application-level authentication and authorization

**Transaction Reconciliation Required:**
- Expired lease does NOT mean transaction failed
- Always check network status before recovery
- Uncertain outcomes require explicit reconciliation

## Related Examples

- **transaction-workflow-recovery**: Transaction outcome reconciliation
- **transaction-workflow-observability**: Workflow monitoring and metrics
- **transaction-workflow-quorum**: Multi-worker approval coordination
- **transaction-workflow-consensus**: Conflict resolution

## References

- [Leases: An Efficient Fault-Tolerant Mechanism for Distributed File Cache Consistency](https://dl.acm.org/doi/10.1145/74850.74870)
- [Fencing Tokens for Distributed Systems](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)
- Stellar SDK Documentation: https://stellar.github.io/js-stellar-sdk/

## License

MIT
