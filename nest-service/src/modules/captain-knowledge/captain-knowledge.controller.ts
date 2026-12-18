import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AdminOnly, Store, StoreContext } from '../../common/decorators';
import type { UploadedFileData } from '../tickets/tickets.dto';
import {
  ApproveFaqDto,
  CreateDocumentDto,
  CreateFaqDto,
  DocumentQueryDto,
  FaqQueryDto,
  ResyncKnowledgeDto,
  SearchKnowledgeDto,
  UpdateFaqDto,
  UploadDocumentDto,
} from './captain-knowledge.dto';
import { CaptainKnowledgeService } from './captain-knowledge.service';

@Controller('captain')
export class CaptainKnowledgeController {
  constructor(private readonly knowledge: CaptainKnowledgeService) {}

  // ---------- FAQs ----------

  @Get('faqs')
  listFaqs(@Store() store: StoreContext, @Query() query: FaqQueryDto) {
    return this.knowledge.listFaqs(store.tenantId, query);
  }

  @AdminOnly()
  @Post('faqs')
  createFaq(@Store() store: StoreContext, @Body() dto: CreateFaqDto) {
    return this.knowledge.createFaq(store, dto);
  }

  @AdminOnly()
  @Patch('faqs/:id')
  updateFaq(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFaqDto,
  ) {
    return this.knowledge.updateFaq(store.tenantId, id, dto);
  }

  @AdminOnly()
  @Post('faqs/:id/approve')
  @HttpCode(200)
  approveFaq(
    @Store() store: StoreContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveFaqDto,
  ) {
    return this.knowledge.approveFaq(store.tenantId, id, dto);
  }

  @AdminOnly()
  @Post('faqs/:id/reject')
  @HttpCode(200)
  rejectFaq(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.knowledge.rejectFaq(store.tenantId, id);
  }

  @AdminOnly()
  @Delete('faqs/:id')
  removeFaq(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.knowledge.removeFaq(store.tenantId, id);
  }

  // ---------- Documents ----------

  @Get('documents')
  listDocuments(@Store() store: StoreContext, @Query() query: DocumentQueryDto) {
    return this.knowledge.listDocuments(store.tenantId, query);
  }

  @AdminOnly()
  @Post('documents')
  createDocument(@Store() store: StoreContext, @Body() dto: CreateDocumentDto) {
    return this.knowledge.createDocument(store.tenantId, dto);
  }

  @AdminOnly()
  @Post('documents/upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  uploadDocument(
    @Store() store: StoreContext,
    @UploadedFile() file: UploadedFileData | undefined,
    @Body() dto: UploadDocumentDto,
  ) {
    if (!file) throw new BadRequestException('Choose a file to upload');
    return this.knowledge.uploadDocument(store.tenantId, dto, file);
  }

  @AdminOnly()
  @Post('documents/:id/refresh')
  @HttpCode(200)
  refreshDocument(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.knowledge.refreshDocument(store.tenantId, id);
  }

  @AdminOnly()
  @Delete('documents/:id')
  removeDocument(@Store() store: StoreContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.knowledge.removeDocument(store.tenantId, id);
  }

  // ---------- Knowledge Sync & Search ----------

  @AdminOnly()
  @Post('knowledge/resync')
  @HttpCode(200)
  resync(@Store() store: StoreContext, @Body() dto: ResyncKnowledgeDto) {
    return this.knowledge.resyncKnowledge(store.tenantId, dto.assistant_id);
  }

  @Get('knowledge/search')
  search(@Store() store: StoreContext, @Query() query: SearchKnowledgeDto) {
    return this.knowledge.searchKnowledge(store.tenantId, query.q, query.assistant_id);
  }
}
