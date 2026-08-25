import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';

// Solo borra el lock si el token todavía coincide con el nuestro (safe release):
// evita que un pod libere por error un lock que ya expiró y fue tomado por otro pod.
const RELEASE_SCRIPT = `
  if redis.call("GET", KEYS[1]) == ARGV[1] then
    return redis.call("DEL", KEYS[1])
  else
    return 0
  end
`;

@Injectable()
export class IdempotencyLockService {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly config: ConfigService,
  ) {}

  private lockKey(idempotencyKey: string): string {
    return `lock:idemp:${idempotencyKey}`;
  }

  private ttlSeconds(): number {
    return this.config.get<number>('IDEMPOTENCY_LOCK_TTL_SECONDS', 30);
  }

  /**
   * Intenta adquirir el lock de coordinación para una Idempotency-Key.
   * Devuelve un token de posesión si lo consigue, o null si otro pod ya lo tiene.
   */
  async acquire(idempotencyKey: string): Promise<string | null> {
    const token = randomUUID();
    const result = await this.redis.set(
      this.lockKey(idempotencyKey),
      token,
      'EX',
      this.ttlSeconds(),
      'NX',
    );
    return result === 'OK' ? token : null;
  }

  async release(idempotencyKey: string, token: string): Promise<void> {
    await this.redis.eval(
      RELEASE_SCRIPT,
      1,
      this.lockKey(idempotencyKey),
      token,
    );
  }
}
