# Spec — Wallet Cash-In

## Objetivo

Servicio de recarga de saldo (Cash-In) vía pasarela de pagos externa, con idempotencia real
multi-pod, máquina de estados explícita, y manejo robusto de webhooks duplicados/fuera de orden.

Challenge de Ligo Tech — Senior Backend Developer. Entrega: 2026-08-25 09:00.

## Alcance (in scope)

- `POST /cash-in` — inicia una operación de recarga, protegido por `Idempotency-Key`.
- `POST /webhooks/payment` — recibe confirmación asíncrona del proveedor de pagos.
- Máquina de estados de la operación (ver `05-state-machine.md`).
- Idempotencia real multi-pod (ver `03-idempotency-concurrency.md`).
- Manejo de webhooks duplicados y fuera de orden (ver `04-webhooks.md`).
- Proveedor de pagos **simulado** (mock controlable) — no hay proveedor real que integrar.
- Tests: idempotencia (multi-pod/concurrencia), duplicidad de webhook, éxito, fallo del proveedor.
- `docker-compose.yml` con 2 réplicas de la app + Postgres + Redis compartidos, para demostrar
  que la idempotencia sobrevive a múltiples instancias.

## Fuera de alcance (explícito, para no sobre-construir)

- Autenticación/autorización de usuarios (se asume `user_id` ya validado aguas arriba, por el API
  Gateway).
- Reconciliación activa contra el proveedor (polling de estado) — se documenta como mejora futura;
  la resolución de ambigüedad depende del webhook.
- Múltiples monedas con conversión — se acepta `currency` pero no hay FX.
- Notificaciones al usuario, dashboard, admin endpoints.
- Migraciones de infra productivas (Kubernetes, CI/CD) — solo Docker Compose local.

## Entregables (checklist del PDF)

- [ ] `POST /cash-in` y `POST /webhooks/payment`
- [ ] Idempotencia real (multi-pod)
- [ ] Máquina de estados de la operación
- [ ] Manejo de webhooks duplicados y fuera de orden
- [ ] Tests mínimos: idempotencia, duplicidad, éxito, fallo del proveedor
- [ ] README: arquitectura, estrategia de idempotencia/concurrencia/retry, manejo de webhooks,
      qué se le pidió al agente de IA y qué se corrigió

## Documentos de este spec

1. `01-architecture.md` — stack, módulos, decisiones y por qué.
2. `02-data-model.md` — entidades y esquema.
3. `03-idempotency-concurrency.md` — estrategia híbrida Redis + Postgres.
4. `04-webhooks.md` — contrato y manejo de duplicados/fuera de orden.
5. `05-state-machine.md` — estados y transiciones de la operación.

El registro de qué se le pidió al agente de IA y qué se corrigió vive directamente en el
`README.md` (sección "Qué le pedí al agente de IA y qué corregí"), no en un doc separado.
