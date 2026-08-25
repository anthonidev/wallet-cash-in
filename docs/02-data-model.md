# Modelo de datos

## `Wallet`

| Campo | Tipo | Notas |
|---|---|---|
| id | uuid PK | |
| user_id | string, unique | 1 wallet por usuario (suficiente para el alcance) |
| balance | decimal(18,2) | nunca se actualiza fuera de una transacción |
| currency | string(3) | |
| updated_at | timestamptz | |

## `Operation`

La entidad central. Une la Idempotency-Key, el request original y el estado.

| Campo | Tipo | Notas |
|---|---|---|
| id | uuid PK | = `operation_id` expuesto en la API |
| idempotency_key | string, **UNIQUE** | header `Idempotency-Key`, es el constraint que hace la idempotencia real |
| user_id | string | |
| amount | decimal(18,2) | |
| currency | string(3) | |
| payment_method | string | |
| status | enum | ver `05-state-machine.md` |
| provider_reference | string, nullable | id devuelto por el proveedor (si respondió) |
| failure_reason | string, nullable | |
| created_at | timestamptz | |
| updated_at | timestamptz | |

El `UNIQUE(idempotency_key)` es la red de seguridad final: aunque el lock de Redis fallara o
expirara, dos INSERT concurrentes con la misma key no pueden coexistir en Postgres.

## `WebhookEvent`

Registro de cada notificación recibida, para deduplicar independientemente de la operación.

| Campo | Tipo | Notas |
|---|---|---|
| id | uuid PK | |
| provider_event_id | string, **UNIQUE** | id del evento que manda el proveedor; base de la deduplicación |
| operation_id | uuid, FK → Operation | puede ser nulo si el evento no matchea ninguna operación conocida (se loggea, no se descarta en silencio) |
| event_type | string | `payment.succeeded` / `payment.failed` |
| payload | jsonb | payload crudo, para auditoría/debug |
| received_at | timestamptz | |
| processed_at | timestamptz, nullable | null si llegó pero no se pudo aplicar (operación no encontrada) |

`UNIQUE(provider_event_id)` resuelve "webhook duplicado" a nivel de storage, no solo de lógica de
aplicación — incluso si dos webhooks duplicados llegan al mismo tiempo a dos pods distintos.

## Índices relevantes

- `Operation.idempotency_key` — unique, lookup en cada `POST /cash-in`.
- `WebhookEvent.provider_event_id` — unique, lookup en cada `POST /webhooks/payment`.
- `Operation.id` — PK, lookup desde webhooks por `operation_id`.
