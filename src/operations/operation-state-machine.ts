import { OperationStatus } from '../../generated/prisma/enums';

/**
 * Transiciones válidas de la operación. Ver docs/05-state-machine.md.
 *
 * Regla de oro: COMPLETED y FAILED son terminales y no tienen salidas. Cualquier
 * intento de transición no listada aquí se considera inválido y debe tratarse
 * como no-op por el llamador (nunca lanzar y romper el flujo del webhook/proveedor).
 */
const VALID_TRANSITIONS: Record<
  OperationStatus,
  ReadonlySet<OperationStatus>
> = {
  [OperationStatus.PENDING]: new Set([
    OperationStatus.PROCESSING,
    OperationStatus.COMPLETED,
    OperationStatus.FAILED,
  ]),
  [OperationStatus.PROCESSING]: new Set([
    OperationStatus.COMPLETED,
    OperationStatus.FAILED,
    OperationStatus.TIMEOUT_RECONCILING,
  ]),
  [OperationStatus.TIMEOUT_RECONCILING]: new Set([
    OperationStatus.COMPLETED,
    OperationStatus.FAILED,
  ]),
  [OperationStatus.COMPLETED]: new Set([]),
  [OperationStatus.FAILED]: new Set([]),
};

export const TERMINAL_STATUSES: ReadonlySet<OperationStatus> = new Set([
  OperationStatus.COMPLETED,
  OperationStatus.FAILED,
]);

export function isTerminal(status: OperationStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function canTransition(
  current: OperationStatus,
  next: OperationStatus,
): boolean {
  if (current === next) return false;
  return VALID_TRANSITIONS[current].has(next);
}
