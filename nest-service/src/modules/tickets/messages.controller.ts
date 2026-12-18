import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Store, StoreContext } from '../../common/decorators';
import { MessagesService } from './messages.service';
import { SendTemplateDto } from '../templates/templates.dto';
import { SendDraftDto, SendFileDto, SendMessageDto, UploadedFileData } from './tickets.dto';

@Controller('tickets/:ticketId')
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  /** GET /tickets/:ticketId/messages */
  @Get('messages')
  list(@Store() store: StoreContext, @Param('ticketId', ParseUUIDPipe) ticketId: string) {
    return this.messages.list(store, ticketId);
  }

  /** POST /tickets/:ticketId/messages  { kind: "outgoing" | "note", content } */
  @Post('messages')
  send(@Store() store: StoreContext, @Param('ticketId', ParseUUIDPipe) ticketId: string, @Body() dto: SendMessageDto) {
    return this.messages.send(store, ticketId, dto);
  }

  /** POST /tickets/:ticketId/messages/file  (multipart: file + kind + content?) — a reply or note with a file */
  @Post('messages/file')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 100 * 1024 * 1024 } })) // the real limit is checked in the service
  sendFile(
    @Store() store: StoreContext,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @UploadedFile() file: UploadedFileData | undefined,
    @Body() dto: SendFileDto,
  ) {
    if (!file) throw new BadRequestException('Choose a file');
    return this.messages.send(store, ticketId, { kind: dto.kind, content: dto.content?.trim() ?? '' }, file);
  }

  /** POST /tickets/:ticketId/messages/template  { template_id, params } — WhatsApp approved template */
  @Post('messages/template')
  sendTemplate(@Store() store: StoreContext, @Param('ticketId', ParseUUIDPipe) ticketId: string, @Body() dto: SendTemplateDto) {
    return this.messages.sendTemplate(store, ticketId, dto);
  }

  /** POST /tickets/:ticketId/messages/:messageId/retry — send a failed reply again */
  @Post('messages/:messageId/retry')
  @HttpCode(200)
  retry(
    @Store() store: StoreContext,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
  ) {
    return this.messages.retry(store, ticketId, messageId);
  }

  /** POST /tickets/:ticketId/drafts/:messageId/send  { content? } — approve Captain's draft */
  @Post('drafts/:messageId/send')
  @HttpCode(200)
  sendDraft(
    @Store() store: StoreContext,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() dto: SendDraftDto,
  ) {
    return this.messages.sendDraft(store, ticketId, messageId, dto);
  }

  /** POST /tickets/:ticketId/drafts/:messageId/discard — throw Captain's draft away */
  @Post('drafts/:messageId/discard')
  @HttpCode(200)
  discardDraft(
    @Store() store: StoreContext,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
  ) {
    return this.messages.discardDraft(store, ticketId, messageId);
  }
}
