# Arquitectura

## Stack

| Capa | Elección | Por qué |
|---|---|---|
| Framework | NestJS (TypeScript) | Pedido en la oferta de Ligo. Módulos, DI e interceptors encajan bien con guards de idempotencia. |
| Base de datos | PostgreSQL | Transacciones ACID y constraints únicos reales — necesarios para que la idempotencia no dependa de un solo proceso. |
| ORM | Prisma | Schema declarativo, migraciones simples, transacciones explícitas fáciles de leer/justificar en el README. |
| Coordinación | Redis | Lock distribuido de corta duración, no fuente de verdad (ver `03-idempotency-concurrency.md`). |
| Contenedores | Docker Compose | 2 réplicas de la app + 1 Postgres + 1 Redis compartidos, para probar multi-pod localmente. |
| Tests | Jest (+ supertest para e2e) | Default de NestJS. |

## Módulos (Nest)

```
src/
  cash-in/
    cash-in.controller.ts      // POST /cash-in
    cash-in.service.ts         // orquesta: lock -> insert -> provider -> transición de estado
  webhooks/
    webhooks.controller.ts     // POST /webhooks/payment
    webhooks.service.ts        // dedup por event_id + transición de estado con guard
  operations/
    operations.repository.ts   // acceso a la tabla operations (Prisma)
    operation-state-machine.ts // transiciones válidas, puras y testeables sin infra
  wallet/
    wallet.service.ts          // crédito de saldo, transaccional junto a la transición a COMPLETED
  payment-provider/
    payment-provider.service.ts       // interfaz
    fake-payment-provider.service.ts  // mock controlable (ver abajo)
  idempotency/
    idempotency-lock.service.ts // wrapper de Redis SET NX EX + release
  prisma/
    prisma.service.ts
  redis/
    redis.service.ts
```

`operation-state-machine.ts` se mantiene sin dependencias de infraestructura (Nest, Prisma, Redis)
para poder testear las transiciones de forma unitaria y rápida.

## Proveedor de pagos simulado

El PDF no da un proveedor real. Se implementa `FakePaymentProviderService` con comportamiento
determinístico controlable por el propio `amount` enviado (convención documentada, no mágica
oculta):

- `amount` termina en `.00` → éxito inmediato.
- `amount` termina en `.01` → falla (rechazado por el proveedor).
- `amount` termina en `.02` → timeout (no responde dentro del timeout configurado; simula la
  "pregunta central" del PDF).
- Cualquier otro caso → éxito con latencia simulada aleatoria (100–500ms).

Esto permite escribir tests deterministas para los 4 casos mínimos exigidos (éxito, fallo,
timeout/duplicidad) sin mockear en cada test.

## Por qué NO en memoria / NO un solo pod

Cualquier estado de idempotencia u operación que viva en memoria del proceso se pierde entre pods
distintos (el balanceador puede mandar el retry a otro pod) y entre reinicios. Por eso todo estado
relevante (operación, lock, eventos de webhook) vive en Postgres o Redis, nunca en una variable de
proceso. Este es el red flag #1 del PDF y el criterio que más pesa en la rúbrica (20%).
