import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { CashInService } from './cash-in.service';
import { CreateCashInDto } from './dto/create-cash-in.dto';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('cash-in')
export class CashInController {
  constructor(private readonly cashInService: CashInService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async cashIn(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreateCashInDto,
  ) {
    if (!idempotencyKey || !UUID_REGEX.test(idempotencyKey)) {
      throw new BadRequestException(
        'El header Idempotency-Key es obligatorio y debe ser un UUID.',
      );
    }

    return this.cashInService.cashIn(idempotencyKey, dto);
  }
}
