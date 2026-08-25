import {
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsString,
} from 'class-validator';

/**
 * Contrato propuesto para POST /webhooks/payment (el PDF no lo define, se
 * justifica en docs/04-webhooks.md).
 */
export class PaymentWebhookDto {
  @IsString()
  @IsNotEmpty()
  event_id: string;

  @IsString()
  @IsNotEmpty()
  operation_id: string;

  @IsIn(['succeeded', 'failed'])
  status: 'succeeded' | 'failed';

  @IsNumber()
  amount: number;

  @IsDateString()
  occurred_at: string;
}
