import {
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Length,
  Max,
} from 'class-validator';

/**
 * Nombres de campo en snake_case a propósito: es el contrato exacto que da el
 * PDF del challenge para POST /cash-in (ver docs/00-spec.md).
 */
export class CreateCashInDto {
  @IsString()
  @IsNotEmpty()
  user_id: string;

  // Tope de negocio razonable para un cash-in, muy por debajo de la
  // capacidad real de Decimal(18,2) — sin esto, un amount absurdamente
  // grande pasa la validación y revienta como overflow numérico sin manejar
  // en Postgres (500 en vez de un 400 claro).
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Max(1_000_000)
  amount: number;

  @IsString()
  @Length(3, 3)
  currency: string;

  @IsString()
  @IsNotEmpty()
  payment_method: string;
}
