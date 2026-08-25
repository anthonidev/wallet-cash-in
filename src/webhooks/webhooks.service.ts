import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { OperationStatus } from '../../generated/prisma/enums';
import { OperationsRepository } from '../operations/operations.repository';
import { PrismaService } from '../prisma/prisma.service';
import { WalletService } from '../wallet/wallet.service';
import type { PaymentWebhookDto } from './dto/payment-webhook.dto';

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly operationsRepo: OperationsRepository,
    private readonly walletService: WalletService,
  ) {}

  async handle(dto: PaymentWebhookDto): Promise<{ received: true }> {
    // 1) Deduplicar por event_id ANTES que nada. UNIQUE(provider_event_id)
    // hace esto atómico incluso si dos duplicados llegan a dos pods a la vez.
    const event = await this.recordEventIfNew(dto);
    if (!event) {
      return { received: true };
    }

    // 2) Buscar la operación referenciada. Un evento huérfano se registra
    // igual (para auditoría) pero no se puede aplicar.
    const operation = await this.operationsRepo.findById(dto.operation_id);
    if (!operation) {
      this.logger.warn(
        `Webhook ${dto.event_id} referencia una operation_id desconocida: ${dto.operation_id}`,
      );
      return { received: true };
    }

    const nextStatus =
      dto.status === 'succeeded'
        ? OperationStatus.COMPLETED
        : OperationStatus.FAILED;

    await this.prisma.$transaction(async (tx) => {
      // 3) Transición guardada por la máquina de estados: si la operación ya
      // está en un estado terminal o la transición no tiene sentido, es un
      // no-op explícito (cubre webhook duplicado/fuera de orden).
      const transition = await this.operationsRepo.transitionStatus(
        tx,
        operation.id,
        nextStatus,
        nextStatus === OperationStatus.FAILED
          ? {
              failureReason:
                'Confirmado como fallido por webhook del proveedor',
            }
          : {},
      );

      if (transition.applied && nextStatus === OperationStatus.COMPLETED) {
        await this.walletService.ensureWallet(
          tx,
          operation.userId,
          operation.currency,
        );
        await this.walletService.credit(tx, operation.userId, operation.amount);
      }

      await tx.webhookEvent.update({
        where: { id: event.id },
        data: { operationId: operation.id, processedAt: new Date() },
      });
    });

    // Siempre 200: un 4xx/5xx le diría al proveedor "reintenta este webhook",
    // lo cual no queremos para un evento ya procesado o inaplicable.
    return { received: true };
  }

  private async recordEventIfNew(dto: PaymentWebhookDto) {
    try {
      return await this.prisma.webhookEvent.create({
        data: {
          providerEventId: dto.event_id,
          eventType: `payment.${dto.status}`,
          payload: dto as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return null;
      }
      throw error;
    }
  }
}
