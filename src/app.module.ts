import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CashInModule } from './cash-in/cash-in.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { WebhooksModule } from './webhooks/webhooks.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    RedisModule,
    CashInModule,
    WebhooksModule,
  ],
})
export class AppModule {}
