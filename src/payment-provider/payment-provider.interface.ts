export interface ChargeParams {
  amount: number;
  currency: string;
  paymentMethod: string;
}

export interface ChargeResult {
  providerReference: string;
  status: 'succeeded' | 'failed';
}

export const PAYMENT_PROVIDER = 'PAYMENT_PROVIDER';

export interface PaymentProvider {
  /**
   * `signal` se aborta cuando el caller deja de esperar (timeout propio).
   * Una implementación real debe pasarlo al cliente HTTP subyacente
   * (fetch/axios) para cancelar la conexión en vez de dejarla viva.
   */
  charge(params: ChargeParams, signal?: AbortSignal): Promise<ChargeResult>;
}
