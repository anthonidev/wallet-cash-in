/**
 * Respuesta de POST /cash-in. `status` en minúsculas y `operation_id` /
 * `new_balance` en snake_case para respetar el contrato del PDF. `new_balance`
 * es null mientras la operación no esté COMPLETED (ver docs/00-spec.md: el
 * contrato del PDF solo muestra el caso de éxito, esto es la extensión
 * razonada para los demás estados).
 */
export interface CashInResponse {
  operation_id: string;
  status: string;
  amount: number;
  new_balance: number | null;
}
