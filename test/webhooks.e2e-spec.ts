import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { PrismaClient } from '../generated/prisma/client';
import { createTestApp, createTestPrisma } from './helpers';

describe('POST /webhooks/payment (e2e)', () => {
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

  function webhook(body: Record<string, unknown>) {
    return request(app.getHttpServer()).post('/webhooks/payment').send(body);
  }

  async function createTimedOutOperation(userId: string, amount: number) {
    const key = randomUUID();
    const res = await request(app.getHttpServer())
      .post('/cash-in')
      .set('Idempotency-Key', key)
      .send({
        user_id: userId,
        amount,
        currency: 'PEN',
        payment_method: 'card_xyz',
      });
    expect(res.body.status).toBe('timeout_reconciling');
    return res.body.operation_id as string;
  }

  it('resuelve una operación en TIMEOUT_RECONCILING cuando llega el webhook de éxito, acreditando el saldo', async () => {
    const userId = `usr_${randomUUID()}`;
    const operationId = await createTimedOutOperation(userId, 12.02);

    const res = await webhook({
      event_id: randomUUID(),
      operation_id: operationId,
      status: 'succeeded',
      amount: 12.02,
      occurred_at: new Date().toISOString(),
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true });

    const operation = await prisma.operation.findUniqueOrThrow({
      where: { id: operationId },
    });
    expect(operation.status).toBe('COMPLETED');

    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    expect(Number(wallet?.balance)).toBe(12.02);
  });

  it('ignora webhooks duplicados (mismo event_id) sin acreditar el saldo dos veces', async () => {
    const userId = `usr_${randomUUID()}`;
    const operationId = await createTimedOutOperation(userId, 8.02);
    const eventId = randomUUID();

    const payload = {
      event_id: eventId,
      operation_id: operationId,
      status: 'succeeded' as const,
      amount: 8.02,
      occurred_at: new Date().toISOString(),
    };

    const first = await webhook(payload);
    const duplicate = await webhook(payload);

    expect(first.status).toBe(200);
    expect(duplicate.status).toBe(200);

    const events = await prisma.webhookEvent.count({
      where: { providerEventId: eventId },
    });
    expect(events).toBe(1);

    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    // Si el duplicado se hubiera reprocesado, el saldo sería 16.04 en vez de 8.02.
    expect(Number(wallet?.balance)).toBe(8.02);
  });

  it('ignora un webhook fuera de orden que intenta revertir una operación ya terminal', async () => {
    const userId = `usr_${randomUUID()}`;
    const operationId = await createTimedOutOperation(userId, 5.02);

    // Primero llega (y aplica) la confirmación de éxito.
    await webhook({
      event_id: randomUUID(),
      operation_id: operationId,
      status: 'succeeded',
      amount: 5.02,
      occurred_at: new Date().toISOString(),
    });

    // Un segundo evento, con otro event_id, llega tarde e intenta marcarla
    // como fallida. La máquina de estados debe ignorarlo (no-op).
    const lateFailure = await webhook({
      event_id: randomUUID(),
      operation_id: operationId,
      status: 'failed',
      amount: 5.02,
      occurred_at: new Date(Date.now() - 60_000).toISOString(),
    });

    expect(lateFailure.status).toBe(200);

    const operation = await prisma.operation.findUniqueOrThrow({
      where: { id: operationId },
    });
    expect(operation.status).toBe('COMPLETED');

    const wallet = await prisma.wallet.findUnique({ where: { userId } });
    expect(Number(wallet?.balance)).toBe(5.02);
  });

  it('registra pero no aplica un webhook que referencia una operation_id desconocida', async () => {
    const res = await webhook({
      event_id: randomUUID(),
      operation_id: randomUUID(),
      status: 'succeeded',
      amount: 1,
      occurred_at: new Date().toISOString(),
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true });
  });
});
