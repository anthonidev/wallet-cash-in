# Wallet Cash-In

![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-8-DC382D?logo=redis&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma&logoColor=white)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![Jest](https://img.shields.io/badge/tests-22%20passing-15C213?logo=jest&logoColor=white)

Challenge técnico — Senior Backend Developer, Ligo Tech. Servicio de recarga de saldo (Cash-In)
vía pasarela de pagos externa, con idempotencia real multi-pod, máquina de estados explícita y
manejo robusto de webhooks duplicados/fuera de orden.

## Inicio rápido

Requisitos: Docker, `make`, `jq`, `bc`, `uuidgen` (los últimos tres ya vienen en macOS; en Linux
puede faltar alguno — el script de demo lo valida y avisa si es así).

```bash
make demo-up   # Postgres + Redis + migración automática + 2 réplicas de la app (app1, app2)
make demo      # 10 requests concurrentes a los 2 pods, misma Idempotency-Key, y verifica en la DB
```

Con esos dos comandos ya queda todo levantado y la idempotencia multi-pod probada de punta a punta
contra contenedores reales. `make help` lista el resto (tests, otros escenarios de demo, desarrollo
local). Índice de este README:

[Resumen](#resumen) · [Arquitectura](#arquitectura) · [Endpoints](#endpoints) ·
[Idempotencia/concurrencia](#estrategia-de-idempotencia-concurrencia-y-retry-resumen) ·
[Máquina de estados](#máquina-de-estados-resumen) · [Webhooks](#manejo-de-webhooks-resumen) ·
[Cómo correr](#cómo-correr) · [Tests](#tests) · [Uso del agente de IA](#qué-le-pedí-al-agente-de-ia-y-qué-corregí)

## Resumen

- **Qué hace:** recibe `POST /cash-in`, cobra a un proveedor de pagos (simulado) y acredita saldo;
  recibe `POST /webhooks/payment` para confirmar el resultado de forma asíncrona.
- **La garantía central:** la misma `Idempotency-Key`, enviada una vez o cien veces, a un pod o a
  cinco, produce **una sola** operación y **un solo** cobro — nunca se llama al proveedor dos veces
  para la misma operación.
- **Cómo se logra:** Postgres (`UNIQUE(idempotency_key)`) como fuente de verdad + Redis como lock
  de coordinación de corta duración — nunca al revés. Detalle en la sección de abajo.
- **Stack:** NestJS 11 · PostgreSQL 18 · Prisma 7 · Redis 8 · Docker Compose.
- **Estado:** 22 tests en verde (8 unitarios + 14 e2e), demo multi-pod verificada con contenedores
  reales, 15 hallazgos de dos rondas de auditoría de código encontrados y corregidos (ver más abajo).

El razonamiento y las decisiones de diseño completas están en [`docs/`](./docs) — este README es el
resumen ejecutable. En particular:

- [`docs/00-spec.md`](./docs/00-spec.md) — alcance y checklist de entregables
- [`docs/01-architecture.md`](./docs/01-architecture.md) — stack y módulos
- [`docs/02-data-model.md`](./docs/02-data-model.md) — modelo de datos
- [`docs/03-idempotency-concurrency.md`](./docs/03-idempotency-concurrency.md) — estrategia de idempotencia/concurrencia/retry
- [`docs/04-webhooks.md`](./docs/04-webhooks.md) — contrato y manejo de duplicados/fuera de orden
- [`docs/05-state-machine.md`](./docs/05-state-machine.md) — estados y transiciones

## Arquitectura

```
APP → API → Cash-In Service ──┬──→ Payment Provider (simulado)
                               ├──→ Postgres (fuente de verdad: operación + wallet)
                               └──→ Redis (lock de coordinación entre pods)
```

| Capa | Elección | Por qué (detalle en docs/01) |
|---|---|---|
| Framework | NestJS 11 | Pedido en la oferta. |
| Base de datos | PostgreSQL 18 | Transacciones ACID + constraints únicos reales. |
| ORM | Prisma 7 (`@prisma/adapter-pg`) | Última versión, ~9 meses en el mercado. |
| Coordinación | Redis 8 | Lock distribuido de corta duración, **no** fuente de verdad. |
| Proveedor de pagos | Mock determinístico | El PDF no da uno real (ver `01-architecture.md`). |

Módulos: `cash-in`, `webhooks`, `operations` (repositorio + máquina de estados), `wallet`,
`payment-provider`, `idempotency` (lock Redis), `prisma`, `redis`.

## Endpoints

### `POST /cash-in`

Header obligatorio: `Idempotency-Key` (UUID).

```jsonc
// Request
{
  "user_id": "usr_abc123",
  "amount": 100.00,
  "currency": "PEN",
  "payment_method": "card_xyz"
}

// Response 200
{
  "operation_id": "op_9f8e7d",
  "status": "completed",   // pending | processing | timeout_reconciling | completed | failed
  "amount": 100.00,
  "new_balance": 350.00    // null hasta que status sea "completed"
}
```

### `POST /webhooks/payment`

Contrato propuesto (no venía dado, justificado en `docs/04-webhooks.md`):

```jsonc
{
  "event_id": "evt_7f3a1c",
  "operation_id": "op_9f8e7d",
  "status": "succeeded",   // succeeded | failed
  "amount": 100.00,
  "occurred_at": "2026-08-25T05:00:00Z"
}
// Response 200: { "received": true }
```

## Estrategia de idempotencia, concurrencia y retry (resumen)

> Pregunta central del PDF: *el proveedor cobra S/100, ocurre un timeout, no sabes si el cobro se
> realizó, el cliente reintenta — ¿cómo evitas cobrar dos veces?*

**Nunca se vuelve a llamar al proveedor para la misma `Idempotency-Key`** una vez que la operación
entra en `PROCESSING`. Si el resultado queda ambiguo (timeout), la operación pasa a
`TIMEOUT_RECONCILING` y solo el webhook la resuelve — el reintento del cliente jamás dispara un
segundo cobro, solo lee el estado actual.

La idempotencia es real multi-pod combinando dos capas con roles distintos (justificación completa
en `docs/03-idempotency-concurrency.md`):

- **Postgres** — `UNIQUE(idempotency_key)` en la tabla `operations`. Es la fuente de verdad: un
  `INSERT` con constraint único es atómico, así que aunque N pods reciban la misma key al mismo
  tiempo, solo uno inserta. Esto por sí solo ya garantiza que nunca se duplica un cobro.
- **Redis** — lock de coordinación (`SET NX EX 30`) tomado *antes* de llamar al proveedor. Evita
  mantener una transacción de Postgres abierta durante la llamada HTTP lenta al proveedor externo,
  y permite responder rápido "en proceso" a duplicados concurrentes sin pegarle a la DB. Si Redis
  falla o el lock expira, Postgres sigue siendo la garantía final.

**Retry:** el cliente puede (y debe) reintentar `POST /cash-in` con la misma `Idempotency-Key` ante
cualquier error — es seguro por diseño. El servicio **nunca** reintenta automáticamente la llamada
al proveedor dentro de la misma operación (retry indiscriminado sobre un cobro de resultado
desconocido es el red flag explícito del PDF).

## Máquina de estados (resumen)

```
PENDING → PROCESSING → COMPLETED           (terminal)
                     → FAILED               (terminal)
                     → TIMEOUT_RECONCILING → COMPLETED | FAILED (vía webhook)
```

Regla de oro: `COMPLETED` y `FAILED` no tienen transiciones salientes. Cualquier webhook duplicado,
fuera de orden, o que intente revertir un estado terminal es un no-op explícito, nunca un error.
Detalle completo y diagrama en `docs/05-state-machine.md`.

## Manejo de webhooks (resumen)

- **Duplicados:** `UNIQUE(provider_event_id)` en la tabla `webhook_events` — dedup atómico incluso
  entre pods distintos.
- **Fuera de orden:** guardado por la máquina de estados (arriba).
- **Webhook antes que la respuesta del propio `POST /cash-in`:** puede mover la operación
  directamente desde `PENDING`; el hilo original relee el estado antes de escribir el suyo.
- Siempre responde `200`, incluso para eventos ya procesados o inaplicables — un error le diría al
  proveedor "reintenta este webhook", que no es lo que queremos.

## Proveedor de pagos simulado

El PDF no da un proveedor real. `FakePaymentProviderService` simula el comportamiento según los
últimos 2 dígitos del `amount` (para tests deterministas):

| `amount` termina en | Comportamiento |
|---|---|
| `.00` | Éxito |
| `.01` | Fallo (rechazado) |
| `.02` | Nunca responde a tiempo → `TIMEOUT_RECONCILING` |
| otro | Éxito con latencia simulada de 100–500ms |

## Cómo correr

### Requisitos

Node 24+, pnpm 10+, Docker, `make` (viene preinstalado en macOS/Linux). Para `make demo*` además:
`jq`, `bc`, `uuidgen`, `curl` (los tres primeros no siempre vienen por defecto en Linux — el script
los valida al arrancar y avisa claro si falta alguno, en vez de fallar a medias).

Todos los comandos del proyecto están en el `Makefile` — corre `make help` para verlos todos con
descripción (instalar, desarrollo local, demo, tests, logs, limpiar).

### Desarrollo local (un solo pod, para iterar)

```bash
make install
make dev   # infra-up + migrate + start:dev
```

### Demo multi-pod (el escenario "5 pods, misma Idempotency-Key" del PDF)

```bash
make demo-up   # Postgres + Redis + migración automática + app1 (:3001) + app2 (:3002)
make demo      # dispara 10 requests concurrentes repartidos entre los 2 pods
```

`make demo` muestra una tabla (pod / HTTP / tiempo / estado) y confirma directamente en Postgres
—no solo por la respuesta HTTP— que solo existe **una** operación y que el saldo no se duplicó:

![Salida de make demo: 10 requests a 2 pods, un único operation_id, saldo acreditado una sola vez](./example/demo.png)

También hay `make demo-fail` (fuerza fallo del proveedor):

![Salida de make demo-fail: la operación queda FAILED sin acreditar saldo ni duplicar el intento](./example/demo-fail.png)

Y `make demo-timeout` — esta no solo fuerza el timeout: al quedar la operación en
`TIMEOUT_RECONCILING`, el script manda el webhook que la resuelve y muestra la transición a
`COMPLETED` con saldo acreditado. Es, en vivo, la respuesta a la pregunta central del PDF ("el
proveedor cobra, hay timeout, ¿cómo evitas cobrar dos veces cuando la confirmación llega tarde?"):

![Salida de make demo-timeout: timeout forzado, resuelto por webhook, operación pasa a COMPLETED](./example/demo-timeout.png)

Detalle del script y el equivalente manual con `curl` en
[`scripts/demo-multipod.sh`](./scripts/demo-multipod.sh).

Para repetir la demo simulando un clon nuevo del repo (Postgres vacío de verdad):

```bash
make clean && make demo-up && make demo
```

### Tests

```bash
make test       # unitarios (máquina de estados)
make test-e2e   # e2e: idempotencia/concurrencia, duplicidad de webhook, éxito, fallo, timeout
```

`test-e2e` corre contra una base de datos y Redis de test dedicados (`.env.test`, DB
`wallet_cashin_test`, Redis logical DB 1) para no pisar los datos de desarrollo — `make test-e2e`
crea y migra esa DB sola si hace falta (target `test-db`).

Cobertura mínima exigida por el PDF, todo verificado (8 unitarios + 14 e2e = 22 tests):

| Requisito | Test |
|---|---|
| Idempotencia (multi-pod/concurrencia) | `cash-in.e2e-spec.ts`: reintentos secuenciales + `Promise.all` con 10 requests simultáneos |
| Race condition sobre el saldo (escenario explícito del PDF) | `cash-in.e2e-spec.ts`: 5 cash-ins concurrentes, keys distintas, mismo usuario — el balance final es la suma exacta, ningún update se pierde |
| Duplicidad (webhook) | `webhooks.e2e-spec.ts`: mismo `event_id` dos veces, saldo acreditado una sola vez |
| Éxito | `cash-in.e2e-spec.ts`: `amount` `.00`, saldo acreditado |
| Fallo del proveedor | `cash-in.e2e-spec.ts`: `amount` `.01`, sin acreditar saldo |
| (extra) Timeout + reconciliación por webhook | `cash-in` + `webhooks` specs combinados |
| (extra) Webhook fuera de orden | `webhooks.e2e-spec.ts`: intento de revertir un estado terminal |
| (extra) Validación de negocio | `cash-in.e2e-spec.ts`: tope de `amount` (400, no 500) y mismatch de moneda secuencial (falla limpio, sin mezclar saldo) |
| (extra) Race condition de moneda | `cash-in.e2e-spec.ts`: dos cash-ins concurrentes en monedas distintas para un usuario **nuevo** (sin wallet previa) — exactamente uno completa |

## Qué le pedí al agente de IA y qué corregí

- **Redis vs. Postgres para idempotencia.** La propuesta inicial de usar Redis como único almacén
  de idempotencia caía en la misma trampa que "variable en memoria": sin garantía de durabilidad,
  un reinicio o eviction puede perder la key y duplicar un cobro real. Se corrigió al modelo híbrido
  de este README (Postgres = fuente de verdad, Redis = solo coordinación).

- **Bug de concurrencia encontrado por el test, no por prueba manual.** Un `curl ... &` en loop de
  shell (concurrencia "de mentira", con jitter de arranque de proceso) daba el resultado correcto
  por casualidad. El test e2e con `Promise.all` (concurrencia real del event loop) encontró que un
  seguidor podía leer "la operación no existe todavía" en la ventana entre que otro pod adquiere el
  lock y su `INSERT` commitea, recibiendo un 409 falso. Corregido con un retry acotado y
  configurable (`waitForInFlightOperation` en `src/cash-in/cash-in.service.ts`).

- **Fricción de tooling con Prisma 7, diagnosticada y corregida, no evitada.** Prisma 7 carga su
  query compiler como WASM vía `import()` dinámico, incompatible con Jest sin
  `--experimental-vm-modules`; y su generador emite imports `.ts` o `.js` según si el Node que
  corre `prisma generate` soporta TypeScript nativo — rompía el build de Docker (Node distinto al
  del host) sin romper el build local. Ambos se corrigieron con configuración explícita
  (`--experimental-vm-modules`, `importFileExtension = "js"`) en vez de bajar a Prisma 6.

- **Dos rondas de auditoría de código completa antes de entregar.** Con la implementación
  terminada, se corrieron revisiones exhaustivas de todo el repo (no un diff) buscando bugs de
  correctitud y robustez — 15 hallazgos reales en total, todos corregidos y re-verificados.

  Primera ronda (10 hallazgos): el más serio, la demo multi-pod fallaba en un clon nuevo porque el
  Dockerfile nunca corría migraciones (quedaba enmascarado en desarrollo porque el volumen local ya
  tenía las tablas de antes). También: un fallo al liberar el lock de Redis podía convertir una
  operación *ya completada* en un 500 para el cliente.

  Segunda ronda (5 hallazgos): el más interesante — la corrección de moneda de la primera ronda
  (leer la wallet antes de cobrar) tenía su propio TOCTOU: dos cash-ins concurrentes para un usuario
  **nuevo** en monedas distintas podían leer ambos "no existe wallet" y pasar la validación. Al
  arreglarlo con un `upsert` atómico, un test de concurrencia real reveló algo más sutil: Prisma 7
  **no** garantiza que dos `upsert()` simultáneos se resuelvan solos vía el `ON CONFLICT` de
  Postgres — uno de los dos puede recibir una violación de constraint sin manejar. Se corrigió
  atrapando ese caso igual que ya se hacía en `createPending` (releer la fila que ganó la carrera en
  vez de propagar el error) — la clase de detalle que solo un test con concurrencia real, no una
  revisión de código a simple vista, puede sacar a la luz.

## Estructura del proyecto

```
src/
  cash-in/          # POST /cash-in
  webhooks/         # POST /webhooks/payment
  operations/       # repositorio + máquina de estados (pura, sin infra)
  wallet/           # crédito de saldo transaccional
  payment-provider/ # interfaz + mock determinístico
  idempotency/      # lock Redis
  prisma/ redis/    # infraestructura
test/               # e2e (supertest + Nest TestingModule)
prisma/             # schema + migraciones
docs/               # spec y decisiones de diseño (ver arriba)
docker-compose.yml  # postgres + redis + 2 réplicas de la app
scripts/            # demo-multipod.sh — verificación en vivo de idempotencia multi-pod
Makefile            # make help — todos los comandos (dev, demo, tests)
example/            # capturas reales de make demo / demo-fail / demo-timeout
```

## Limitaciones conocidas / trabajo futuro

Documentado explícitamente como fuera de alcance en `docs/00-spec.md`: sin auth de usuarios (se
asume validado aguas arriba), sin reconciliación activa contra el proveedor (la resolución de
`TIMEOUT_RECONCILING` depende del webhook — un job periódico de reconciliación sería el siguiente
paso natural en producción), sin conversión de moneda, sin firma HMAC en el webhook.
