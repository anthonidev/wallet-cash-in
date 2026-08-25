import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { PaymentWebhookDto } from './dto/payment-webhook.dto';
import { WebhooksService } from './webhooks.service';

@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooksService: WebhooksService) {}

  @Post('payment')
  @HttpCode(HttpStatus.OK)
  async paymentWebhook(@Body() dto: PaymentWebhookDto) {
    return this.webhooksService.handle(dto);
  }
}
