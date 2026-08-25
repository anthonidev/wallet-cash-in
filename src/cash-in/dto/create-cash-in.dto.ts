import {
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Length,
} from 'class-validator';

/**
 * Nombres de campo en snake_case a propósito: es el contrato exacto que da el
 * PDF del challenge para POST /cash-in (ver docs/00-spec.md).
 */
export class CreateCashInDto {
  @IsString()
  @IsNotEmpty()
  user_id: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amount: number;

  @IsString()
  @Length(3, 3)
  currency: string;

  @IsString()
  @IsNotEmpty()
  payment_method: string;
}
