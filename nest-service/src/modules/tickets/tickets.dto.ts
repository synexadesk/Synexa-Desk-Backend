import { OmitType, PartialType } from '@nestjs/mapped-types';
import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsArray, IsBoolean, IsDateString, IsIn, IsObject, IsOptional, IsString, Length } from 'class-validator';
import { IsId } from '../../common/is-id';
import { PageQuery } from '../../common/pagination';
import { TICKET_PRIORITIES, TICKET_STATUSES, TICKET_TYPES } from '../../common/values';

type Status = (typeof TICKET_STATUSES)[number];

// "open,pending" → ["open", "pending"]
const commaList = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.split(',').map((s) => s.trim()) : value);

// GET /tickets?view=mine&status=open,pending&inbox_id=…&team_id=…&label=vip&search=4821&page=1
export class TicketListQuery extends PageQuery {
  @IsOptional() @IsIn(['mine', 'unassigned', 'all'])
  view?: 'mine' | 'unassigned' | 'all';

  @IsOptional() @Transform(commaList) @IsIn(TICKET_STATUSES, { each: true })
  status?: Status[];

  @IsOptional() @IsId() inbox_id?: string;
  @IsOptional() @IsId() team_id?: string;
  @IsOptional() @IsString() label?: string; // label title
  @IsOptional() @IsString() search?: string; // subject, customer name, ticket number or words in the messages
}

// POST /tickets
export class CreateTicketDto {
  @IsId()
  inbox_id: string;

  @IsString() @Length(1, 300)
  subject: string;

  @IsOptional() @IsId() contact_id?: string | null;
  @IsOptional() @IsIn(TICKET_PRIORITIES) priority?: (typeof TICKET_PRIORITIES)[number];
  @IsOptional() @IsIn(TICKET_TYPES) type?: (typeof TICKET_TYPES)[number];
  @IsOptional() @IsId() team_id?: string | null;
  @IsOptional() @IsId() assignee_member_id?: string | null;
  @IsOptional() @IsString() order_number?: string | null;

  // Settings → SLA policy for this ticket (null = none). Its due times are worked out for you.
  @IsOptional() @IsId() sla_policy_id?: string | null;
}

// PATCH /tickets/:id/ai — the AI on / off button of one chat
export class SetTicketAiDto {
  @IsBoolean()
  enabled: boolean;
}

// PATCH /tickets/:id — send only what changes
export class UpdateTicketDto extends PartialType(OmitType(CreateTicketDto, ['inbox_id'] as const)) {
  @IsOptional() @IsIn(TICKET_STATUSES)
  status?: Status;

  // true = hand the ticket to Captain (AI). Setting a person as assignee turns this off.
  @IsOptional() @IsBoolean()
  assigned_to_ai?: boolean;

  @IsOptional() @IsDateString()
  snoozed_until?: string | null;

  // Only the keys you send are changed, e.g. { "order_number": "#4821" }
  @IsOptional() @IsObject()
  custom_attributes?: Prisma.InputJsonObject;
}

// PUT /tickets/:id/labels  { "label_ids": ["…"] }  (replaces the list)
export class SetTicketLabelsDto {
  @IsArray() @IsId({ each: true })
  label_ids: string[];
}

// POST /tickets/:id/messages
export class SendMessageDto {
  @IsIn(['outgoing', 'note'])
  kind: 'outgoing' | 'note'; // outgoing = reply to the customer, note = private note for the team

  @IsString() @Length(1, 10000)
  content: string;
}

// POST /tickets/:id/drafts/:messageId/send
export class SendDraftDto {
  @IsOptional() @IsString() @Length(1, 10000)
  content?: string; // the agent's edited text; leave it out to send the AI text as it is
}

// POST /tickets/:id/messages/file — the form fields next to the file (the text is optional)
export class SendFileDto {
  @IsIn(['outgoing', 'note'])
  kind: 'outgoing' | 'note';

  @IsOptional() @IsString() @Length(0, 10000)
  content?: string;
}

/** The uploaded file as the upload middleware (multer) hands it over: only what we use */
export interface UploadedFileData {
  originalname: string;
  mimetype: string;
  size: number; // bytes
  buffer: Buffer;
}
