import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Operation } from '../../generated/prisma/client';
import { OperationStatus } from '../../generated/prisma/enums';
import { IdempotencyLockService } from '../idempotency/idempotency-lock.service';
import { OperationsRepository } from '../operations/operations.repository';
import {
  PAYMENT_PROVIDER,
  type ChargeResult,
  type PaymentProvider,
} from '../payment-provider/payment-provider.interface';
import { PrismaService } from '../prisma/prisma.service';
import { WalletService } from '../wallet/wallet.service';
import type { CashInResponse } from './cash-in-response.interface';
import type { CreateCashInDto } from './dto/create-cash-in.dto';

const TIMEOUT = Symbol('timeout');

@Injectable()
export class CashInService {
  private readonly logger = new Logger(CashInService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly operationsRepo: OperationsRepository,
    private readonly walletService: WalletService,
    private readonly lock: IdempotencyLockService,
    private readonly config: ConfigService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async cashIn(
    idempotencyKey: string,
    dto: CreateCashInDto,
  ): Promise<CashInResponse> {
    // 1) Fast path: si la operación ya existe (doble click, retry de la app,
    // o incluso un pod hermano que ya la resolvió), se devuelve tal cual sin
    // volver a tocar Redis ni al proveedor.
    const existing =
      await this.operationsRepo.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      return this.toResponse(existing);
    }

    // 2) Coordinar con otros pods vía Redis antes de llamar al proveedor
    // (ver docs/03-idempotency-concurrency.md: Redis coordina, no es la
    // fuente de verdad).
    const token = await this.lock.acquire(idempotencyKey);
    if (!token) {
      const inFlight = await this.waitForInFlightOperation(idempotencyKey);
      if (inFlight) {
        return this.toResponse(inFlight);
      }
      throw new ConflictException(
        'La operación ya está siendo procesada por otro pod, reintenta en breve con la misma Idempotency-Key.',
      );
    }

    try {
      // 3) INSERT con UNIQUE(idempotency_key) como red de seguridad final.
      const { created, operation } = await this.operationsRepo.createPending({
        idempotencyKey,
        userId: dto.user_id,
        amount: dto.amount,
        currency: dto.currency,
        paymentMethod: dto.payment_method,
      });

      if (!created) {
        return this.toResponse(operation);
      }

      return await this.process(operation);
    } finally {
      await this.lock.release(idempotencyKey, token);
    }
  }

  /**
   * Cuando no ganamos el lock, otro pod ya está insertando la fila, pero hay
   * una ventana de milisegundos entre que ese pod adquiere el lock y su
   * INSERT llega a Postgres. Sin este retry acotado, un seguidor legítimo
   * podía leer "no existe" en esa ventana y recibir un 409 falso en vez del
   * estado en curso (detectado con un test de concurrencia real vía
   * Promise.all, no con curls secuenciales — ver README.md, sección "Qué le
   * pedí al agente de IA").
   */
  private async waitForInFlightOperation(
    idempotencyKey: string,
  ): Promise<Operation | null> {
    const attempts = 5;
    const delayMs = 50;
    for (let i = 0; i < attempts; i++) {
      const operation =
        await this.operationsRepo.findByIdempotencyKey(idempotencyKey);
      if (operation) return operation;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    return null;
  }

  private async process(operation: Operation): Promise<CashInResponse> {
    const toProcessing = await this.prisma.$transaction((tx) =>
      this.operationsRepo.transitionStatus(
        tx,
        operation.id,
        OperationStatus.PROCESSING,
      ),
    );

    if (!toProcessing.applied) {
      // Un webhook ganó la carrera y ya resolvió la operación (PENDING ->
      // COMPLETED/FAILED) antes de que este hilo la moviera a PROCESSING.
      return this.toResponse(toProcessing.operation);
    }

    const timeoutMs = this.config.get<number>(
      'PAYMENT_PROVIDER_TIMEOUT_MS',
      5000,
    );

    const result = await this.callProviderWithTimeout(operation, timeoutMs);

    if (result === TIMEOUT) {
      // Resultado ambiguo: nunca se reintenta el cobro. Se espera al webhook
      // para resolverlo (ver docs/04-webhooks.md).
      const timedOut = await this.prisma.$transaction((tx) =>
        this.operationsRepo.transitionStatus(
          tx,
          operation.id,
          OperationStatus.TIMEOUT_RECONCILING,
        ),
      );
      return this.toResponse(timedOut.operation);
    }

    if (result.status === 'succeeded') {
      const completed = await this.prisma.$transaction(async (tx) => {
        const transition = await this.operationsRepo.transitionStatus(
          tx,
          operation.id,
          OperationStatus.COMPLETED,
          { providerReference: result.providerReference },
        );
        if (transition.applied) {
          await this.walletService.ensureWallet(
            tx,
            operation.userId,
            operation.currency,
          );
          await this.walletService.credit(
            tx,
            operation.userId,
            operation.amount,
          );
        }
        return transition;
      });
      return this.toResponse(completed.operation);
    }

    const failed = await this.prisma.$transaction((tx) =>
      this.operationsRepo.transitionStatus(
        tx,
        operation.id,
        OperationStatus.FAILED,
        {
          providerReference: result.providerReference,
          failureReason: 'Pago rechazado por el proveedor',
        },
      ),
    );
    return this.toResponse(failed.operation);
  }

  /**
   * Corre la llamada al proveedor contra un timeout explícito. Cualquier
   * error de red también se trata como ambiguo (TIMEOUT), nunca como fallo
   * confirmado: no sabemos si el proveedor procesó el cobro antes de fallar
   * la conexión.
   */
  private callProviderWithTimeout(
    operation: Operation,
    timeoutMs: number,
  ): Promise<ChargeResult | typeof TIMEOUT> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(TIMEOUT), timeoutMs);

      this.provider
        .charge({
          amount: Number(operation.amount),
          currency: operation.currency,
          paymentMethod: operation.paymentMethod,
        })
        .then((result) => {
          clearTimeout(timer);
          resolve(result);
        })
        .catch((error) => {
          clearTimeout(timer);
          this.logger.error(
            `Error de red llamando al proveedor para operation=${operation.id}: ${error}`,
          );
          resolve(TIMEOUT);
        });
    });
  }

  private async toResponse(operation: Operation): Promise<CashInResponse> {
    let newBalance: number | null = null;
    if (operation.status === OperationStatus.COMPLETED) {
      const wallet = await this.prisma.wallet.findUnique({
        where: { userId: operation.userId },
      });
      newBalance = wallet ? Number(wallet.balance) : null;
    }

    return {
      operation_id: operation.id,
      status: operation.status.toLowerCase(),
      amount: Number(operation.amount),
      new_balance: newBalance,
    };
  }
}
