# Idempotencia y Concurrencia

## La pregunta central del PDF

> El proveedor cobra S/100. Antes de responder, ocurre un timeout. No sabes si el cobro se
> realizó. El cliente reintenta. ¿Cómo evitas cobrar dos veces?

**Respuesta corta:** nunca se vuelve a llamar al proveedor para la misma `Idempotency-Key` una vez
que la operación pasó a `PROCESSING`. Si el resultado quedó ambiguo (timeout), la operación entra
en `TIMEOUT_RECONCILING` y se resuelve exclusivamente cuando llega el webhook — el reintento del
cliente jamás dispara una segunda llamada al proveedor, solo consulta el estado actual.

## Por qué híbrido (Redis + Postgres) y no uno solo

- **Solo Postgres (constraint único) ya garantiza corrección**: un `INSERT` con
  `UNIQUE(idempotency_key)` es atómico, así que 5 pods con la misma key solo permiten que uno
  inserte. Esto por sí solo resuelve el problema de duplicación.
- **El problema que Postgres solo no resuelve bien:** la llamada al proveedor externo es lenta
  (cientos de ms a segundos). Si se serializa con `SELECT ... FOR UPDATE` y se mantiene la
  transacción abierta durante esa llamada HTTP, se agota el connection pool y se generan locks de
  fila de larga duración — mala práctica.
- **Redis resuelve la coordinación, no la verdad:** un lock (`SET NX EX 30`) sobre la
  `idempotency_key` se toma *antes* de llamar al proveedor y se libera después, sin mantener
  ninguna transacción de Postgres abierta durante la llamada externa. Si Redis se cae o el lock
  expira, Postgres sigue siendo la garantía final — nunca se duplica el cobro, en el peor caso se
  rechaza temporalmente una request legítima con 409/425 y el cliente reintenta.

Esto es deliberado: usar Redis como único almacén de idempotencia caería en la misma trampa que
"variable en memoria" si hay eviction o reinicio. Aquí Redis nunca es la fuente de verdad de si el
dinero se movió o no.

## Flujo de `POST /cash-in`

1. **Fast path**: buscar `Operation` por `idempotency_key` en Postgres.
   - Si existe y está en estado terminal (`COMPLETED`/`FAILED`) → devolver esa respuesta tal cual
     (200), sin tocar Redis ni al proveedor. Esto cubre "doble click" y "retry automático de la
     app" sin costo extra.
   - Si existe y sigue `PENDING`/`PROCESSING`/`TIMEOUT_RECONCILING` → devolver el estado actual
     (202 o 200 con `status` en curso), sin reprocesar.
2. Si no existe: intentar adquirir el lock Redis `lock:idemp:{key}` (`SET NX EX 30`).
   - **No se obtiene** → otro pod está en medio del flujo ahora mismo. Volver a 1) tras un breve
     retry (la fila puede no existir aún por una ventana de milisegundos entre el lock y el
     insert); si sigue sin existir, responder 409 "processing, retry".
   - **Se obtiene** → continuar.
3. `INSERT Operation(status=PENDING, idempotency_key, ...)`. El `UNIQUE` es la red de seguridad:
   si el INSERT falla por colisión (caso extremo: lock expiró y otro pod ya insertó), se atrapa el
   error, se libera el lock propio y se devuelve el estado de la fila ya existente (paso 1).
4. `status → PROCESSING`. Se llama al proveedor con un timeout explícito.
5. Resultado:
   - **Éxito síncrono** → transacción Postgres: crédito de `Wallet.balance` + `status → COMPLETED`
     en la misma transacción (atomicidad saldo/estado). Se libera el lock.
   - **Fallo síncrono** → `status → FAILED`. Se libera el lock.
   - **Timeout / sin respuesta** → `status → TIMEOUT_RECONCILING`. Se libera el lock igual (no
     tiene sentido retenerlo: si el pod muere aquí, el TTL de 30s lo libera solo). La resolución
     queda pendiente del webhook (`04-webhooks.md`).

## Reinicio del servicio a mitad de operación

Si el pod muere entre el paso 3 y el 5, la `Operation` queda en Postgres en `PENDING` o
`PROCESSING`, durable. El lock Redis expira solo por TTL. Un reintento del cliente (o un job de
reconciliación, fuera de alcance pero mencionado como mejora futura) puede retomarla sin perder
información — nunca se pierde el registro de que la operación existe, solo se pierde el hilo en
memoria que la estaba procesando.

## Estrategia de retry

- **El cliente** puede y debe reintentar `POST /cash-in` con la **misma** `Idempotency-Key` ante
  cualquier error de red o 5xx — es seguro por diseño (paso 1 del flujo).
- **El servicio nunca reintenta automáticamente la llamada al proveedor** dentro de una misma
  operación: un retry indiscriminado sobre un cobro cuyo resultado es desconocido es exactamente
  el red flag que el PDF marca explícitamente. La ambigüedad se resuelve por webhook, no por
  reintento ciego.
- Timeout HTTP al proveedor configurado explícitamente (ej. 5s) — nunca esperar indefinidamente.
