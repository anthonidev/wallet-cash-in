import { OperationStatus } from '../../generated/prisma/enums';
import { canTransition, isTerminal } from './operation-state-machine';

describe('operation-state-machine', () => {
  it('allows the happy path PENDING -> PROCESSING -> COMPLETED', () => {
    expect(
      canTransition(OperationStatus.PENDING, OperationStatus.PROCESSING),
    ).toBe(true);
    expect(
      canTransition(OperationStatus.PROCESSING, OperationStatus.COMPLETED),
    ).toBe(true);
  });

  it('allows PROCESSING -> FAILED and PROCESSING -> TIMEOUT_RECONCILING', () => {
    expect(
      canTransition(OperationStatus.PROCESSING, OperationStatus.FAILED),
    ).toBe(true);
    expect(
      canTransition(
        OperationStatus.PROCESSING,
        OperationStatus.TIMEOUT_RECONCILING,
      ),
    ).toBe(true);
  });

  it('allows TIMEOUT_RECONCILING to resolve later via webhook', () => {
    expect(
      canTransition(
        OperationStatus.TIMEOUT_RECONCILING,
        OperationStatus.COMPLETED,
      ),
    ).toBe(true);
    expect(
      canTransition(
        OperationStatus.TIMEOUT_RECONCILING,
        OperationStatus.FAILED,
      ),
    ).toBe(true);
  });

  it('allows a webhook to resolve PENDING directly if it wins the race with the API response', () => {
    expect(
      canTransition(OperationStatus.PENDING, OperationStatus.COMPLETED),
    ).toBe(true);
    expect(canTransition(OperationStatus.PENDING, OperationStatus.FAILED)).toBe(
      true,
    );
  });

  it('never allows leaving a terminal state (COMPLETED)', () => {
    expect(
      canTransition(OperationStatus.COMPLETED, OperationStatus.FAILED),
    ).toBe(false);
    expect(
      canTransition(OperationStatus.COMPLETED, OperationStatus.PROCESSING),
    ).toBe(false);
    expect(
      canTransition(OperationStatus.COMPLETED, OperationStatus.PENDING),
    ).toBe(false);
  });

  it('never allows leaving a terminal state (FAILED)', () => {
    expect(
      canTransition(OperationStatus.FAILED, OperationStatus.COMPLETED),
    ).toBe(false);
    expect(
      canTransition(OperationStatus.FAILED, OperationStatus.PROCESSING),
    ).toBe(false);
  });

  it('rejects a same-state transition (duplicate webhook re-applying the same terminal status)', () => {
    expect(
      canTransition(OperationStatus.COMPLETED, OperationStatus.COMPLETED),
    ).toBe(false);
    expect(
      canTransition(OperationStatus.PENDING, OperationStatus.PENDING),
    ).toBe(false);
  });

  it('identifies terminal statuses', () => {
    expect(isTerminal(OperationStatus.COMPLETED)).toBe(true);
    expect(isTerminal(OperationStatus.FAILED)).toBe(true);
    expect(isTerminal(OperationStatus.PENDING)).toBe(false);
    expect(isTerminal(OperationStatus.PROCESSING)).toBe(false);
    expect(isTerminal(OperationStatus.TIMEOUT_RECONCILING)).toBe(false);
  });
});
