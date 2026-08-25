import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Sin esto, un SIGTERM (docker compose down, rolling deploy) no garantiza
  // que corran los OnModuleDestroy de Prisma/Redis — las conexiones se
  // cortarían abruptamente en vez de cerrarse limpio.
  app.enableShutdownHooks();

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  Logger.log(`Wallet Cash-In escuchando en el puerto ${port}`, 'Bootstrap');
}
void bootstrap();
