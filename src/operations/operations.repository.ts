import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type Operation } from '../../generated/prisma/client';
import { OperationStatus } from '../../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { canTransition } from './operation-state-machine';

export interface CreatePendingInput {
  idempotencyKey: string;
  userId: string;
  amount: Prisma.Decimal | number;
  currency: string;
  paymentMethod: string;
}

export interface TransitionResult {
  applied: boolean;
  operation: Operation;
}

@Injectable()
export class OperationsRepository {
  private readonly logger = new Logger(OperationsRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  findByIdempotencyKey(idempotencyKey: string): Promise<Operation | null> {
    return this.prisma.operation.findUnique({ where: { idempotencyKey } });
  }

  findById(id: string): Promise<Operation | null> {
    return this.prisma.operation.findUnique({ where: { id } });
  }

  /**
   * Inserta la operación en PENDING. El UNIQUE(idempotency_key) es la red de
   * seguridad final de la idempotencia: si el INSERT colisiona (otra
   * transacción ganó la carrera), se devuelve la fila ya existente en vez de
   * fallar. Ver docs/03-idempotency-concurrency.md.
   */
  async createPending(input: CreatePendingInput): Promise<{
    created: boolean;
    operation: Operation;
  }> {
    try {
      const operation = await this.prisma.operation.create({
        data: {
          idempotencyKey: input.idempotencyKey,
          userId: input.userId,
          amount: input.amount,
          currency: input.currency,
          paymentMethod: input.paymentMethod,
          status: OperationStatus.PENDING,
        },
      });
      return { created: true, operation };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.operation.findUniqueOrThrow({
          where: { idempotencyKey: input.idempotencyKey },
        });
        return { created: false, operation: existing };
      }
      throw error;
    }
  }

  /**
   * Aplica una transición de estado dentro de una transacción, con row lock
   * (`FOR UPDATE`) para que dos escritores concurrentes sobre la misma
   * operación (ej. respuesta síncrona del proveedor vs. webhook) nunca pisen
   * el estado del otro. Si la transición no es válida según la máquina de
   * estados, es un no-op explícito (`applied: false`), nunca una excepción.
   */
  async transitionStatus(
    tx: Prisma.TransactionClient,
    operationId: string,
    nextStatus: OperationStatus,
    data: Partial<Pick<Operation, 'providerReference' | 'failureReason'>> = {},
  ): Promise<TransitionResult> {
    await tx.$queryRawUnsafe(
      `SELECT id FROM operations WHERE id = $1 FOR UPDATE`,
      operationId,
    );
    const current = await tx.operation.findUniqueOrThrow({
      where: { id: operationId },
    });

    if (!canTransition(current.status, nextStatus)) {
      if (current.status === nextStatus) {
        // Re-aplicar el mismo estado (ej. webhook duplicado ya procesado) es
        // benigno y esperado, no una anomalía.
        this.logger.debug(
          `Transición no-op operation=${operationId}: ya está en ${current.status}`,
        );
      } else {
        // Esto sí es una anomalía real: algo intentó mover la operación
        // fuera de un estado terminal, o saltarse la máquina de estados.
        this.logger.warn(
          `Transición rechazada operation=${operationId}: ${current.status} -> ${nextStatus} no es válida`,
        );
      }
      return { applied: false, operation: current };
    }

    const operation = await tx.operation.update({
      where: { id: operationId },
      data: { status: nextStatus, ...data },
    });

    return { applied: true, operation };
  }
}
