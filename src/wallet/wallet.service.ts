import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';

@Injectable()
export class WalletService {
  /**
   * Garantiza que exista una wallet para el usuario. Se llama fuera de
   * cualquier transacción explícita (antes de cobrar, ver
   * cash-in.service.ts) precisamente porque el propio `upsert` necesita
   * comportarse como una operación atómica de una sola fila.
   *
   * OJO: bajo concurrencia real, Prisma 7 NO garantiza que dos `upsert()`
   * simultáneos se resuelvan silenciosamente vía el ON CONFLICT de
   * Postgres — se comprobó en los tests (test/cash-in.e2e-spec.ts, "race
   * condition sobre el saldo") que uno de los dos puede recibir un P2002
   * (unique constraint) sin más. Se atrapa igual que en
   * operations.repository.ts#createPending: si perdemos la carrera,
   * releemos la fila que sí ganó en vez de propagar el error.
   */
  async ensureWallet(
    tx: Prisma.TransactionClient,
    userId: string,
    currency: string,
  ) {
    try {
      return await tx.wallet.upsert({
        where: { userId },
        update: {},
        create: { userId, currency, balance: 0 },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return tx.wallet.findUniqueOrThrow({ where: { userId } });
      }
      throw error;
    }
  }

  /**
   * Acredita el saldo. Debe llamarse siempre dentro de la transacción que
   * también mueve la Operation a COMPLETED, para que saldo y estado nunca
   * queden desincronizados.
   */
  async credit(
    tx: Prisma.TransactionClient,
    userId: string,
    amount: Prisma.Decimal | number,
  ) {
    return tx.wallet.update({
      where: { userId },
      data: { balance: { increment: amount } },
    });
  }
}
