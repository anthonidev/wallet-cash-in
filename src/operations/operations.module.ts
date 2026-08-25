import { Module } from '@nestjs/common';
import { OperationsRepository } from './operations.repository';

@Module({
  providers: [OperationsRepository],
  exports: [OperationsRepository],
})
export class OperationsModule {}
