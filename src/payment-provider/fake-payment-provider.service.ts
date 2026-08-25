import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ChargeParams,
  ChargeResult,
  PaymentProvider,
} from './payment-provider.interface';

/** Se resuelve tras `ms`, o se rechaza antes si `signal` se aborta — evita
 * dejar un timer vivo en segundo plano cuando el caller deja de esperar. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      },
      { once: true },
    );
  });
}

/**
 * Proveedor de pagos simulado. El PDF del challenge no da un proveedor real,
 * así que se define este mock determinístico (ver docs/01-architecture.md)
 * para poder escribir tests reproducibles de éxito, fallo y timeout sin mockear
 * caso por caso:
 *
 *  - amount termina en .00 -> éxito
 *  - amount termina en .01 -> fallo (rechazado por el proveedor)
 *  - amount termina en .02 -> nunca responde a tiempo (simula el timeout de la
 *    "pregunta central" del PDF)
 *  - cualquier otro caso -> éxito con latencia simulada de 100-500ms
 */
@Injectable()
export class FakePaymentProviderService implements PaymentProvider {
  private readonly logger = new Logger(FakePaymentProviderService.name);

  async charge(
    params: ChargeParams,
    signal?: AbortSignal,
  ): Promise<ChargeResult> {
    const cents = Math.round(params.amount * 100) % 100;
    const providerReference = `prov_${randomUUID()}`;

    if (cents === 2) {
      this.logger.warn(
        `Simulando proveedor colgado (sin respuesta) para amount=${params.amount}`,
      );
      // Nunca resuelve dentro de un timeout razonable; el caller debe correr
      // esto contra su propio timeout y tratarlo como TIMEOUT_RECONCILING.
      // Si el caller aborta, el delay se rechaza y liberamos el timer.
      await delay(60_000, signal);
      return { providerReference, status: 'succeeded' };
    }

    await delay(100 + Math.random() * 400, signal);

    if (cents === 1) {
      return { providerReference, status: 'failed' };
    }

    return { providerReference, status: 'succeeded' };
  }
}
