import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { ConnectService } from '../channels/connect.service';
import { ConnectInboxDto, CreateInboxDto, EmailSettingsDto, UpdateInboxDto } from './inboxes.dto';
import { InboxesService } from './inboxes.service';

@Controller('inboxes')
export class InboxesController {
  constructor(
    private readonly inboxes: InboxesService,
    private readonly channels: ConnectService,
  ) {}

  /** GET /inboxes */
  @Get()
  list(@Store() store: StoreContext) {
    return this.inboxes.list(store);
  }

  /** GET /inboxes/:id */
  @Get(':id')
  get(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.inboxes.get(store, id);
  }

  /** POST /inboxes (administrators) */
  @AdminOnly()
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateInboxDto) {
    return this.inboxes.create(store, dto);
  }

  /** PATCH /inboxes/:id (administrators) */
  @AdminOnly()
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateInboxDto) {
    return this.inboxes.update(store, id, dto);
  }

  /** DELETE /inboxes/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.inboxes.remove(store, id);
  }

  // ---------- Connecting the channel ----------

  /** POST /inboxes/:id/connect  { credentials: {…} } — checks the keys with the provider, saves them encrypted */
  @AdminOnly()
  @Post(':id/connect')
  @HttpCode(200)
  connect(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ConnectInboxDto) {
    return this.channels.connect(store, id, dto.credentials);
  }

  /** POST /inboxes/:id/disconnect — forgets the keys */
  @AdminOnly()
  @Post(':id/disconnect')
  @HttpCode(200)
  disconnect(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.channels.disconnect(store, id);
  }

  /** GET /inboxes/:id/email-settings (no passwords) */
  @AdminOnly()
  @Get(':id/email-settings')
  emailSettings(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.channels.emailSettings(store, id);
  }

  /** PUT /inboxes/:id/email-settings — IMAP + SMTP, tested before saving */
  @AdminOnly()
  @Put(':id/email-settings')
  saveEmailSettings(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: EmailSettingsDto) {
    return this.channels.saveEmailSettings(store, id, dto);
  }
}
