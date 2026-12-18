import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';
import { IsId } from '../../common/is-id';

// GET /templates?inbox_id=
export class TemplateListQuery {
  @IsOptional() @IsId()
  inbox_id?: string;
}

// POST /templates — sent to Meta for review (status "pending" until they answer)
export class CreateTemplateDto {
  @IsId()
  inbox_id: string; // a connected WhatsApp inbox

  @Matches(/^[a-z0-9_]{1,512}$/, { message: 'name: lowercase letters, numbers and _ only (like order_shipped)' })
  name: string;

  @IsIn(['marketing', 'utility', 'authentication'])
  category: 'marketing' | 'utility' | 'authentication';

  @IsOptional() @IsString() @Length(2, 10)
  language?: string; // "en", "en_US", "ur"

  @IsString() @Length(1, 1024)
  body: string; // "Hi {{1}}, your order {{2}} has shipped"
}

// POST /templates/sync { inbox_id } — get the templates and their review status from Meta
export class SyncTemplatesDto {
  @IsId()
  inbox_id: string;
}

// POST /tickets/:id/messages/template — send an approved template (works after the 24-hour window)
export class SendTemplateDto {
  @IsId()
  template_id: string;

  // The values for {{1}}, {{2}}… in order
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true })
  params?: string[];
}
