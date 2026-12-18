import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { AdminOnly, NeedsPermission, Store, StoreContext } from '../../common/decorators';
import { AddNoteDto, ContactListQuery, CreateContactDto, ImportContactsDto, MergeContactsDto, SetContactLabelsDto, UpdateContactDto } from './contacts.dto';
import { ContactsService } from './contacts.service';

@NeedsPermission('contact_manage') // custom roles need "Manage contacts"
@Controller('contacts')
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}

  /** GET /contacts?search=&label=&city=&company_id=&segment_id=&page=&per_page= */
  @Get()
  list(@Store() store: StoreContext, @Query() query: ContactListQuery) {
    return this.contacts.list(store, query);
  }

  /** GET /contacts/active — customers with the website chat open right now */
  @Get('active')
  active(@Store() store: StoreContext) {
    return this.contacts.active(store);
  }

  /** GET /contacts/imports — earlier CSV imports */
  @Get('imports')
  imports(@Store() store: StoreContext) {
    return this.contacts.imports(store);
  }

  /** POST /contacts/import  { file_name, rows: [{ name, email, phone, city, country }] } */
  @Post('import')
  importContacts(@Store() store: StoreContext, @Body() dto: ImportContactsDto) {
    return this.contacts.importContacts(store, dto);
  }

  /** POST /contacts/:id/merge  { other_contact_id } — the other one is moved into this one */
  @Post(':id/merge')
  @HttpCode(200)
  merge(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MergeContactsDto) {
    return this.contacts.merge(store, id, dto.other_contact_id);
  }

  /** GET /contacts/:id */
  @Get(':id')
  get(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.contacts.get(store, id);
  }

  /** POST /contacts */
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateContactDto) {
    return this.contacts.create(store, dto);
  }

  /** PATCH /contacts/:id */
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateContactDto) {
    return this.contacts.update(store, id, dto);
  }

  /** DELETE /contacts/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.contacts.remove(store, id);
  }

  /** PUT /contacts/:id/labels  { label_ids } */
  @Put(':id/labels')
  setLabels(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetContactLabelsDto) {
    return this.contacts.setLabels(store, id, dto);
  }

  /** POST /contacts/:id/notes  { body } */
  @Post(':id/notes')
  addNote(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddNoteDto) {
    return this.contacts.addNote(store, id, dto);
  }

  /** DELETE /contacts/:id/notes/:noteId */
  @Delete(':id/notes/:noteId')
  removeNote(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('noteId', ParseUUIDPipe) noteId: string,
  ) {
    return this.contacts.removeNote(store, id, noteId);
  }
}
