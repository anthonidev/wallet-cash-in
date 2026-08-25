# Webhooks — `POST /webhooks/payment`

El PDF no da contrato para este endpoint (a diferencia de `/cash-in`, que sí viene definido). Se
define aquí y se justifica en el README, dado que "no hay una única respuesta correcta".

## Contrato propuesto

```
POST /webhooks/payment

// Request
{
  "event_id": "evt_7f3a1c",        // id único del evento, lo genera el proveedor
  "operation_id": "op_9f8e7d",     // referencia a la operación (= Operation.id / operation_id de /cash-in)
  "status": "succeeded" | "failed",
  "amount": 100.00,
  "occurred_at": "2026-08-24T21:00:00Z"  // timestamp del proveedor, no de recepción
}

// Response
200 OK  { "received": true }
```

No se modela autenticación de webhook (firma HMAC, etc.) — fuera de alcance declarado, pero se
menciona en el README como gap conocido para producción.

## Flujo de procesamiento

1. **Deduplicar por `event_id` antes que nada.** `INSERT WebhookEvent(provider_event_id=event_id, ...)`
   con `UNIQUE(provider_event_id)`.
   - Si el INSERT falla por colisión → el evento ya fue visto (por este pod o cualquier otro).
     Responder `200 { received: true }` sin reprocesar. Esto resuelve "webhook duplicado" a nivel
     de storage, no de lógica aplicativa — funciona igual aunque dos duplicados lleguen a dos pods
     distintos al mismo tiempo.
2. Buscar la `Operation` por `operation_id`.
   - Si no existe (evento huérfano, proveedor mandó algo que no reconocemos) → se guarda el
     `WebhookEvent` igual (para auditoría) con `processed_at = null`, se responde 200 (nunca se le
     hace retry-storm al proveedor por un evento que no podemos mapear), se loggea como anomalía.
3. Dentro de una transacción con `SELECT ... FOR UPDATE` sobre la fila de `Operation`:
   - Calcular el estado destino (`COMPLETED` si `status=succeeded`, `FAILED` si `status=failed`).
   - Consultar `canTransition(operation.status, destino)` (ver `05-state-machine.md`).
   - Si la transición es válida → aplicarla. Si el destino es `COMPLETED`, acreditar
     `Wallet.balance` en la misma transacción.
   - Si la transición **no** es válida (la operación ya está en un estado terminal, o el destino
     no tiene sentido desde el estado actual) → **no-op deliberado**: se marca el `WebhookEvent`
     como `processed_at = now()` igual (ya fue "atendido", solo que no cambió nada) y se responde
     200. Esto resuelve "webhook fuera de orden" sin devolver error al proveedor (un error
     provocaría reintentos infinitos de su lado).
4. Responder `200` siempre que el evento se haya podido deduplicar/registrar, incluso si no mutó
   nada — un 4xx/5xx le indicaría al proveedor "reintenta este webhook", lo cual no es lo que se
   quiere para un evento ya procesado o inaplicable.

## Casos cubiertos explícitamente

| Escenario del PDF | Cómo se resuelve |
|---|---|
| Webhook duplicado | `UNIQUE(provider_event_id)` en el INSERT, atómico incluso entre pods. |
| Webhook fuera de orden | Guard de la máquina de estados: nunca se sale de un estado terminal; transición inválida = no-op. |
| Webhook antes que la respuesta del API | El webhook puede mover `PENDING → COMPLETED/FAILED` directamente; el hilo original relee estado antes de escribir el suyo. |
| Reinicio del servicio a mitad de operación | El webhook no depende de que el pod original siga vivo — llega a cualquier pod, lee/escribe en Postgres, resuelve la operación igual. |

## Nota sobre reconciliación activa (fuera de alcance, mencionado para el README)

Si el webhook nunca llega (proveedor caído, evento perdido), la operación queda indefinidamente en
`TIMEOUT_RECONCILING`. La solución completa de producción sería un job periódico que consulte
activamente el estado en el proveedor para operaciones en ese estado por más de N minutos. No se
implementa por alcance (3–4h), pero se documenta como el siguiente paso obvio.
