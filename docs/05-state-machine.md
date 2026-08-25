# Máquina de estados de la operación

## Estados

- `PENDING` — operación creada, aún no se llamó al proveedor.
- `PROCESSING` — llamada al proveedor en curso.
- `TIMEOUT_RECONCILING` — la llamada al proveedor no respondió a tiempo; resultado ambiguo,
  esperando confirmación por webhook.
- `COMPLETED` — pago confirmado exitoso, saldo acreditado. **Terminal.**
- `FAILED` — pago confirmado fallido/rechazado. **Terminal.**

## Transiciones válidas

```
PENDING             → PROCESSING
PROCESSING          → COMPLETED            (respuesta síncrona del proveedor, o webhook)
PROCESSING          → FAILED               (respuesta síncrona del proveedor, o webhook)
PROCESSING          → TIMEOUT_RECONCILING  (timeout esperando al proveedor)
TIMEOUT_RECONCILING → COMPLETED            (webhook llega después, confirma éxito)
TIMEOUT_RECONCILING → FAILED               (webhook llega después, confirma fallo)
PENDING             → COMPLETED / FAILED   (webhook "gana la carrera" y llega antes que la
                                             respuesta síncrona del propio POST /cash-in)
```

## Regla de oro: nunca se sale de un estado terminal

`COMPLETED` y `FAILED` no tienen transiciones salientes. Cualquier evento (webhook duplicado,
fuera de orden, o incluso un webhook contradictorio) que llegue después de alcanzar un estado
terminal se **registra y se ignora** a efectos de mutar la operación. Esto es lo que hace segura
la máquina de estados frente a:

- **Webhook duplicado**: el segundo evento intenta `COMPLETED → COMPLETED`; se detecta como no-op
  (mismo estado) y se responde 200 sin reaplicar el crédito de saldo.
- **Webhook fuera de orden**: si por algún motivo llegara primero un evento de "fallo" tardío
  después de que otro evento ya movió la operación a `COMPLETED`, la transición
  `COMPLETED → FAILED` no está en la tabla de transiciones válidas → se rechaza y se loggea como
  anomalía, nunca se revierte un pago ya acreditado por una notificación tardía.
- **Webhook antes que la respuesta del API**: si el webhook llega estando la operación en
  `PENDING` (el hilo original todavía espera al proveedor), el webhook puede mover directamente
  `PENDING → COMPLETED/FAILED`. Cuando el hilo original recibe su propia respuesta del proveedor,
  primero relee el estado actual de la operación; si ya es terminal, no vuelve a mutarla (idem
  regla de oro) y simplemente devuelve el estado ya resuelto.

## Implementación

`operation-state-machine.ts` expone una función pura:

```ts
canTransition(current: OperationStatus, next: OperationStatus): boolean
```

Se consulta **dentro de la misma transacción de Postgres** que hace el `UPDATE`, usando el estado
leído con lock de fila (`SELECT ... FOR UPDATE`) justo antes de escribir — así la comprobación y la
escritura son atómicas frente a otra transacción concurrente (ej. el webhook y la respuesta
síncrona del proveedor llegando casi al mismo tiempo).

## Diagrama

```
            ┌─────────┐
            │ PENDING │
            └────┬────┘
                 │ provider call iniciada
                 ▼
          ┌──────────────┐        webhook tardío (éxito)      ┌───────────┐
          │  PROCESSING  ├───────────────────────────────────►│ COMPLETED │ (terminal)
          └──────┬───────┘                                    └───────────┘
                 │                                                   ▲
     ┌───────────┼────────────────────┐                              │
     │ timeout   │ éxito síncrono     │ fallo síncrono                │ webhook
     ▼           ▼                    ▼                               │
┌─────────────────────┐         ┌───────────┐                        │
│ TIMEOUT_RECONCILING  ├────────►│  FAILED   │ (terminal)             │
└──────────┬───────────┘         └───────────┘                        │
           │ webhook confirma éxito                                   │
           └────────────────────────────────────────────────────────┘
```
