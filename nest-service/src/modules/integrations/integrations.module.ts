import { Module } from '@nestjs/common';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { WebhookSender } from './webhook-sender.service';

// Settings → Integrations: webhooks (WebhookSender listens to ticket / contact events) + dashboard apps
@Module({
  controllers: [IntegrationsController],
  providers: [IntegrationsService, WebhookSender],
})
export class IntegrationsModule {}
