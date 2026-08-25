import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { PrismaClient } from '../generated/prisma/client';
import { createTestApp, createTestPrisma } from './helpers';

describe('POST /cash-in (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  function cashIn(idempotencyKey: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .post('/cash-in')
      .set('Idempotency-Key', idempotencyKey)
      .send(body);
  }

  it('procesa un cash-in exitoso y acredita el saldo (amount .00 = éxito simulado)', async () => {
    const userId = `usr_${randomUUID()}`;
    const key = randomUUID();

    const res = await cashIn(key, {
      user_id: userId,
      amount: 40.0,
      currency: 'PEN',
      payment_method: 'card_xyz',
    });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('completed');
    expect(res.body.new_balance).toBe(40);

    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    expect(Number(wallet?.balance)).toBe(40);
  });

  it('es idempotente ante reintentos secuenciales con la misma Idempotency-Key (doble click / retry de la app)', async () => {
    const userId = `usr_${randomUUID()}`;
    const key = randomUUID();
    const body = {
      user_id: userId,
      amount: 15.0,
      currency: 'PEN',
      payment_method: 'card_xyz',
    };

    const first = await cashIn(key, body);
    const second = await cashIn(key, body);
    const third = await cashIn(key, body);

    expect(first.body.operation_id).toBeDefined();
    expect(second.body.operation_id).toBe(first.body.operation_id);
    expect(third.body.operation_id).toBe(first.body.operation_id);

    const operations = await prisma.operation.count({
      where: { idempotencyKey: key },
    });
    expect(operations).toBe(1);

    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    // Si no fuera idempotente, 3 requests habrían acreditado 45 en vez de 15.
    expect(Number(wallet?.balance)).toBe(15);
  });

  it('es idempotente bajo concurrencia real: N requests simultáneos con la misma key producen una única operación (simula multi-pod)', async () => {
    const userId = `usr_${randomUUID()}`;
    const key = randomUUID();
    const body = {
      user_id: userId,
      amount: 20.0,
      currency: 'PEN',
      payment_method: 'card_xyz',
    };

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => cashIn(key, body)),
    );

    const operationIds = new Set(responses.map((r) => r.body.operation_id));
    expect(operationIds.size).toBe(1);

    const operations = await prisma.operation.count({
      where: { idempotencyKey: key },
    });
    expect(operations).toBe(1);

    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    expect(Number(wallet?.balance)).toBe(20);
  });

  it('no pierde updates de saldo bajo carrera real: N cash-ins concurrentes con Idempotency-Keys DISTINTAS para el mismo usuario suman correctamente (race condition sobre el saldo, escenario explícito del PDF)', async () => {
    const userId = `usr_${randomUUID()}`;
    const amounts = [10.0, 15.0, 20.0, 25.0, 30.0];
    const expectedTotal = amounts.reduce((sum, a) => sum + a, 0);

    // A diferencia del test de idempotencia (misma key -> una sola
    // operación), acá cada request es una operación legítima y distinta.
    // Lo que se prueba es que `wallet.credit()` (UPDATE ... SET balance =
    // balance + $1) no pierde ningún incremento cuando N transacciones
    // concurrentes tocan la misma fila de wallet al mismo tiempo.
    const responses = await Promise.all(
      amounts.map((amount) =>
        cashIn(randomUUID(), {
          user_id: userId,
          amount,
          currency: 'PEN',
          payment_method: 'card_xyz',
        }),
      ),
    );

    const operationIds = new Set(responses.map((r) => r.body.operation_id));
    expect(operationIds.size).toBe(amounts.length);
    responses.forEach((r) => expect(r.body.status).toBe('completed'));

    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    // Si se hubiera perdido un update, el balance sería menor a 100 (la suma
    // de las 5 operaciones), aunque cada una individualmente diga "completed".
    expect(Number(wallet?.balance)).toBe(expectedTotal);
  });

  it('maneja el fallo del proveedor sin acreditar saldo (amount .01 = fallo simulado)', async () => {
    const userId = `usr_${randomUUID()}`;
    const key = randomUUID();

    const res = await cashIn(key, {
      user_id: userId,
      amount: 30.01,
      currency: 'PEN',
      payment_method: 'card_xyz',
    });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('failed');
    expect(res.body.new_balance).toBeNull();

    // La wallet SÍ se crea (en 0) — ensureWallet corre antes de cobrar, a
    // propósito, para poder validar la moneda de forma atómica sin la
    // ventana de carrera de un SELECT separado (ver cash-in.service.ts). Lo
    // que importa es que el saldo nunca se mueva de 0.
    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    expect(Number(wallet?.balance)).toBe(0);
  });

  it('deja la operación en TIMEOUT_RECONCILING cuando el proveedor no responde a tiempo (amount .02), sin acreditar saldo ni cobrar dos veces al reintentar', async () => {
    const userId = `usr_${randomUUID()}`;
    const key = randomUUID();
    const body = {
      user_id: userId,
      amount: 10.02,
      currency: 'PEN',
      payment_method: 'card_xyz',
    };

    const res = await cashIn(key, body);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('timeout_reconciling');
    expect(res.body.new_balance).toBeNull();

    // El cliente reintenta (misma Idempotency-Key): NO debe volver a llamar
    // al proveedor ni cambiar el resultado, solo devolver el estado actual.
    const retry = await cashIn(key, body);
    expect(retry.body.operation_id).toBe(res.body.operation_id);
    expect(retry.body.status).toBe('timeout_reconciling');

    // La wallet SÍ se crea (en 0) — ver nota en el test de fallo de arriba.
    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    expect(Number(wallet?.balance)).toBe(0);
  });

  it('rechaza el request si falta el header Idempotency-Key', async () => {
    const res = await request(app.getHttpServer())
      .post('/cash-in')
      .send({
        user_id: `usr_${randomUUID()}`,
        amount: 10,
        currency: 'PEN',
        payment_method: 'card_xyz',
      });

    expect(res.status).toBe(400);
  });

  it('rechaza un amount que excede el tope de negocio con 400, no con un 500 de overflow de DB', async () => {
    const res = await cashIn(randomUUID(), {
      user_id: `usr_${randomUUID()}`,
      amount: 999_999_999,
      currency: 'PEN',
      payment_method: 'card_xyz',
    });

    expect(res.status).toBe(400);
  });

  it('rechaza (sin mezclar saldo) un cash-in en una moneda distinta a la ya registrada en la wallet del usuario', async () => {
    const userId = `usr_${randomUUID()}`;

    const first = await cashIn(randomUUID(), {
      user_id: userId,
      amount: 25.0,
      currency: 'PEN',
      payment_method: 'card_xyz',
    });
    expect(first.body.status).toBe('completed');

    const second = await cashIn(randomUUID(), {
      user_id: userId,
      amount: 5.0,
      currency: 'USD',
      payment_method: 'card_xyz',
    });

    expect(second.status).toBe(200);
    expect(second.body.status).toBe('failed');

    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    // Si se hubiera mezclado, el balance sería 30 y/o la moneda habría cambiado.
    expect(Number(wallet?.balance)).toBe(25);
    expect(wallet?.currency).toBe('PEN');
  });

  it('no mezcla monedas bajo carrera real: dos cash-ins concurrentes en monedas distintas para un usuario NUEVO (ninguna wallet previa) solo dejan pasar una', async () => {
    const userId = `usr_${randomUUID()}`;

    // A diferencia del test anterior (secuencial: la wallet ya existe cuando
    // llega el segundo request), acá ambos requests son la PRIMERA operación
    // del usuario, disparados al mismo tiempo — el escenario real que un
    // SELECT-then-compare no atómico puede dejar pasar (TOCTOU).
    const [resPen, resUsd] = await Promise.all([
      cashIn(randomUUID(), {
        user_id: userId,
        amount: 25.0,
        currency: 'PEN',
        payment_method: 'card_xyz',
      }),
      cashIn(randomUUID(), {
        user_id: userId,
        amount: 5.0,
        currency: 'USD',
        payment_method: 'card_xyz',
      }),
    ]);

    const statuses = [resPen.body.status, resUsd.body.status].sort();
    // Exactamente una completa y la otra falla — nunca las dos completas.
    expect(statuses).toEqual(['completed', 'failed']);

    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    // La wallet queda en una sola moneda, con el balance de una sola
    // operación (25 o 5, nunca 30, y nunca con la moneda mezclada).
    expect(['PEN', 'USD']).toContain(wallet?.currency);
    expect([25, 5]).toContain(Number(wallet?.balance));
  });
});
