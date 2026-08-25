import { Module } from '@nestjs/common';
import { FakePaymentProviderService } from './fake-payment-provider.service';
import { PAYMENT_PROVIDER } from './payment-provider.interface';

@Module({
  providers: [
    {
      provide: PAYMENT_PROVIDER,
      useClass: FakePaymentProviderService,
    },
  ],
  exports: [PAYMENT_PROVIDER],
})
export class PaymentProviderModule {}
