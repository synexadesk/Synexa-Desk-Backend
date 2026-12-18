import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import { CreateTicketDto, SetTicketAiDto, SetTicketLabelsDto, TicketListQuery, UpdateTicketDto } from './tickets.dto';
import { TicketsService } from './tickets.service';

@Controller('tickets')
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  /** GET /tickets?view=&status=&inbox_id=&team_id=&label=&search=&page=&per_page= */
  @Get()
  list(@Store() store: StoreContext, @Query() query: TicketListQuery) {
    return this.tickets.list(store, query);
  }

  /** GET /tickets/counters — needs a reply / awaiting / solved today */
  @Get('counters')
  counters(@Store() store: StoreContext) {
    return this.tickets.counters(store);
  }

  /** GET /tickets/:id */
  @Get(':id')
  get(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.tickets.get(store, id);
  }

  /** POST /tickets */
  @Post()
  create(@Store() store: StoreContext, @Body() dto: CreateTicketDto) {
    return this.tickets.create(store, dto);
  }

  /** PATCH /tickets/:id  (status, priority, assignee, team, snooze …) */
  @Patch(':id')
  update(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTicketDto) {
    return this.tickets.update(store, id, dto);
  }

  /** PATCH /tickets/:id/ai  { enabled } — turn Captain on or off for this chat */
  @Patch(':id/ai')
  setAi(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetTicketAiDto) {
    return this.tickets.setAi(store, id, dto.enabled);
  }

  /** POST /tickets/:id/csat — send the satisfaction survey to the customer now */
  @Post(':id/csat')
  sendCsat(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.tickets.sendCsat(store, id);
  }

  /** DELETE /tickets/:id (administrators) */
  @AdminOnly()
  @Delete(':id')
  remove(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.tickets.remove(store, id);
  }

  /** PUT /tickets/:id/labels  { label_ids } */
  @Put(':id/labels')
  setLabels(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetTicketLabelsDto) {
    return this.tickets.setLabels(store, id, dto);
  }
}
