import { BadRequestException, Body, Controller, Get, Headers, Ip, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Public } from '../../common/decorators';
import { StartSessionDto, WidgetAskDto, WidgetFileDto, WidgetMessageDto, WidgetMessagesQuery, WidgetTokenQuery } from './widget.dto';
import { WidgetService } from './widget.service';

/**
 * Public API for the chat widget on shop websites (no login).
 *   inbox  → ?token=<widget token>          (public, it is inside the website's code)
 *   person → x-visitor-token: <visitor token>  (from POST /widget/sessions, kept in the browser)
 */
@Public()
@Controller('widget')
export class WidgetController {
  constructor(private readonly widget: WidgetService) {}

  /** GET /widget/config?token=… — colors, texts, pre-chat form, online or away */
  @Get('config')
  config(@Query() query: WidgetTokenQuery, @Headers('origin') origin?: string) {
    return this.widget.config(query.token, origin);
  }

  /** POST /widget/sessions  { token, name?, email?, phone? } → { visitor_token } */
  @Post('sessions')
  startSession(@Body() dto: StartSessionDto, @Headers('origin') origin?: string) {
    return this.widget.startSession(dto, origin);
  }

  /** POST /widget/ask  { token, message, history? } → { reply, handoff } — the assistant answers; nothing is saved (a website's "ask us" box) */
  @Post('ask')
  ask(@Body() dto: WidgetAskDto, @Ip() ip: string, @Headers('origin') origin?: string) {
    return this.widget.ask(dto, ip, origin);
  }

  /** POST /widget/messages  { token, content }  (header x-visitor-token) */
  @Post('messages')
  send(@Body() dto: WidgetMessageDto, @Headers('x-visitor-token') visitorToken?: string, @Headers('origin') origin?: string) {
    return this.widget.sendMessage(dto.token, visitorToken, dto.content, origin, { ticketId: dto.ticket_id, newChat: dto.new_chat });
  }

  /** POST /widget/messages/file  (multipart: token, file, content?, ticket_id?, new_chat?)  (header x-visitor-token) */
  @Post('messages/file')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 100 * 1024 * 1024 } })) // the real limit is checked in the service
  sendFile(
    @Body() dto: WidgetFileDto,
    @UploadedFile() file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined,
    @Headers('x-visitor-token') visitorToken?: string,
    @Headers('origin') origin?: string,
  ) {
    if (!file) throw new BadRequestException('Choose a file');
    return this.widget.sendFile(dto.token, visitorToken, file, dto.content, origin, { ticketId: dto.ticket_id, newChat: dto.new_chat === 'true' });
  }

  /** GET /widget/messages?token=…&after=…  (header x-visitor-token) — the chat history */
  @Get('messages')
  list(@Query() query: WidgetMessagesQuery, @Headers('x-visitor-token') visitorToken?: string, @Headers('origin') origin?: string) {
    return this.widget.messages(query.token, visitorToken, query.after, origin);
  }
}
