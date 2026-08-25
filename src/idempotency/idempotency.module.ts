import { Module } from '@nestjs/common';
import { IdempotencyLockService } from './idempotency-lock.service';

@Module({
  providers: [IdempotencyLockService],
  exports: [IdempotencyLockService],
})
export class IdempotencyModule {}
