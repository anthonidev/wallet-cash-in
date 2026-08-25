import { Module } from '@nestjs/common';
import { IdempotencyModule } from '../idempotency/idempotency.module';
import { OperationsModule } from '../operations/operations.module';
import { PaymentProviderModule } from '../payment-provider/payment-provider.module';
import { WalletModule } from '../wallet/wallet.module';
import { CashInController } from './cash-in.controller';
import { CashInService } from './cash-in.service';

@Module({
  imports: [
    OperationsModule,
    WalletModule,
    IdempotencyModule,
    PaymentProviderModule,
  ],
  controllers: [CashInController],
  providers: [CashInService],
  exports: [CashInService],
})
export class CashInModule {}
