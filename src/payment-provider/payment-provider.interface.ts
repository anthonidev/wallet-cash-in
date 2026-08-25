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
  charge(params: ChargeParams): Promise<ChargeResult>;
}
