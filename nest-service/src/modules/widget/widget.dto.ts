import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length, MaxLength, ValidateNested } from 'class-validator';
import { IsId } from '../../common/is-id';

// ?token=<the inbox's widget token>
export class WidgetTokenQuery {
  @IsString() @Length(3, 200)
  token: string;
}

// GET /widget/messages?token=…&after=<last message id the widget has>
export class WidgetMessagesQuery extends WidgetTokenQuery {
  @IsOptional() @IsId()
  after?: string;
}

// POST /widget/sessions — the pre-chat form
export class StartSessionDto extends WidgetTokenQuery {
  @IsOptional() @IsString() @Length(1, 100) name?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @Length(3, 30) phone?: string;
}

// POST /widget/messages
// POST /widget/messages/file — multipart: the file + these fields (all values arrive as text)
export class WidgetFileDto extends WidgetTokenQuery {
  @IsOptional() @IsString() @Length(0, 5000)
  content?: string; // an optional caption

  @IsOptional() @IsId()
  ticket_id?: string;

  @IsOptional() @IsString()
  new_chat?: string; // "true" = start another ticket
}

export class WidgetMessageDto extends WidgetTokenQuery {
  @IsString() @Length(1, 5000)
  content: string;

  @IsOptional() @IsId()
  ticket_id?: string; // the chat the visitor is writing in (from the ticket_id of earlier messages)

  @IsOptional() @IsBoolean()
  new_chat?: boolean; // "New chat": start another ticket
}

// POST /widget/ask — one question to the inbox's assistant, with nothing saved (no contact, ticket or message)
export class WidgetAskTurnDto {
  @IsIn(['customer', 'assistant'])
  from: 'customer' | 'assistant';

  @IsString() @MaxLength(1000)
  text: string;
}

export class WidgetAskDto extends WidgetTokenQuery {
  @IsString() @Length(1, 500)
  message: string;

  // What was said before in this page's chat. The page keeps it; the server keeps nothing.
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => WidgetAskTurnDto)
  history?: WidgetAskTurnDto[];
}
