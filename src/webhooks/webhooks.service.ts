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
    try {
      // Todo el manejo del webhook (registrar el evento + aplicar la
      // transición + acreditar) corre en UNA sola transacción. Si el proceso
      // crashea a mitad de camino, nada de esto queda a medias: el evento no
      // se marca como "visto" a menos que también se haya aplicado, así que
      // un reintento del proveedor con el mismo event_id se puede procesar
      // limpio en vez de quedar deduplicado para siempre sin haberse
      // aplicado nunca.
      await this.prisma.$transaction(async (tx) => {
        // 1) Deduplicar por event_id. Se chequea explícitamente antes de
        // insertar (camino común, rápido); el UNIQUE(provider_event_id) es
        // la red de seguridad para el caso extremo de una carrera real entre
        // dos copias del mismo evento llegando al mismo tiempo.
        const alreadySeen = await tx.webhookEvent.findUnique({
          where: { providerEventId: dto.event_id },
        });
        if (alreadySeen) {
          return;
        }

        const event = await tx.webhookEvent.create({
          data: {
            providerEventId: dto.event_id,
            eventType: `payment.${dto.status}`,
            payload: dto as unknown as Prisma.InputJsonValue,
          },
        });

        // 2) Buscar la operación referenciada. Un evento huérfano se
        // registra igual (para auditoría) pero no se puede aplicar.
        const operation = await tx.operation.findUnique({
          where: { id: dto.operation_id },
        });
        if (!operation) {
          this.logger.warn(
            `Webhook ${dto.event_id} referencia una operation_id desconocida: ${dto.operation_id}`,
          );
          return;
        }

        if (Number(operation.amount) !== dto.amount) {
          this.logger.warn(
            `Webhook ${dto.event_id} para operation=${operation.id} trae amount=${dto.amount}, ` +
              `pero la operación es por ${Number(operation.amount)}. Se acredita el monto real de la ` +
              `operación, no el del webhook — revisar posible bug del proveedor o payload mal enrutado.`,
          );
        }

        const nextStatus =
          dto.status === 'succeeded'
            ? OperationStatus.COMPLETED
            : OperationStatus.FAILED;

        // 3) Transición guardada por la máquina de estados: si la operación
        // ya está en un estado terminal o la transición no tiene sentido, es
        // un no-op explícito (cubre webhook duplicado/fuera de orden).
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
          await this.walletService.credit(
            tx,
            operation.userId,
            operation.amount,
          );
        }

        await tx.webhookEvent.update({
          where: { id: event.id },
          data: { operationId: operation.id, processedAt: new Date() },
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // Carrera real y rara: dos copias del mismo evento pasaron el
        // chequeo de "ya visto" casi al mismo tiempo. El UNIQUE constraint
        // rechazó a una; la otra ya aplicó todo. Tratar como no-op.
        return { received: true };
      }
      throw error;
    }

    // Siempre 200: un 4xx/5xx le diría al proveedor "reintenta este webhook",
    // lo cual no queremos para un evento ya procesado o inaplicable.
    return { received: true };
  }
}
