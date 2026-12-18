import { PartialType } from '@nestjs/mapped-types';
import { ArrayMinSize, IsArray, IsIn, IsString, Length, Matches } from 'class-validator';

/** What a webhook can ask for (Settings → Integrations → Webhooks) */
export const WEBHOOK_EVENTS = ['ticket_created', 'ticket_updated', 'ticket_solved', 'message_created', 'contact_created'] as const;

// POST /integrations/webhooks  { url, events }
export class CreateWebhookDto {
  @IsString() @Length(1, 500) @Matches(/^https?:\/\/\S+$/, { message: 'url must start with https://' })
  url: string;

  @IsArray() @ArrayMinSize(1) @IsIn(WEBHOOK_EVENTS, { each: true })
  events: string[];
}

export class UpdateWebhookDto extends PartialType(CreateWebhookDto) {}

// POST /integrations/dashboard-apps  { name, url } — a web page shown as a tab next to the ticket
export class CreateDashboardAppDto {
  @IsString() @Length(1, 80)
  name: string;

  @IsString() @Length(1, 500) @Matches(/^https:\/\/\S+$/, { message: 'url must start with https://' })
  url: string;
}

export class UpdateDashboardAppDto extends PartialType(CreateDashboardAppDto) {}
