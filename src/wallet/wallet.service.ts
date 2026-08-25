import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';

@Injectable()
export class WalletService {
  /**
   * Garantiza que exista una wallet para el usuario. Debe correr dentro de la
   * misma transacción que crédito/operación para que sea consistente.
   */
  async ensureWallet(
    tx: Prisma.TransactionClient,
    userId: string,
    currency: string,
  ) {
    return tx.wallet.upsert({
      where: { userId },
      update: {},
      create: { userId, currency, balance: 0 },
    });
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
