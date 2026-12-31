import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { FileStorage } from '../../common/file-storage';
import { mustBeInStore } from '../../common/same-store';
import { DatabaseService } from '../../database/database.service';
import type { UploadedFileData } from '../tickets/tickets.dto';
import {
  ApproveFaqDto,
  CreateDocumentDto,
  CreateFaqDto,
  DocumentQueryDto,
  FaqQueryDto,
  UpdateFaqDto,
  UploadDocumentDto,
} from './captain-knowledge.dto';
import { KnowledgeSyncService } from './knowledge-sync';

const ALLOWED_EXTENSIONS = /\.(pdf|txt|md)$/i;
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'application/octet-stream',
]);

@Injectable()
export class CaptainKnowledgeService {
  constructor(
    private readonly db: DatabaseService,
    private readonly storage: FileStorage,
    private readonly sync: KnowledgeSyncService,
  ) {}

  // ---------- FAQs ----------

  async listFaqs(tenantId: string, query: FaqQueryDto) {
    const search = query.search?.trim();
    const rows = await this.db.forTenant(tenantId, (tx) =>
      tx.captain_faqs.findMany({
        where: {
          ...(query.assistant_id ? { assistant_id: query.assistant_id } : {}),
          ...(query.status ? { status: query.status } : {}),
          ...(search
            ? {
                OR: [
                  { question: { contains: search, mode: 'insensitive' } },
                  { answer: { contains: search, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        include: {
          tenant_members: { select: { users: { select: { name: true } } } },
        },
        orderBy: { updated_at: 'desc' },
      }),
    );

    const ticketIds = [...new Set(rows.flatMap((r) => r.source_ticket_ids ?? []))];
    const tickets = ticketIds.length
      ? await this.db.forTenant(tenantId, (tx) =>
          tx.tickets.findMany({ where: { id: { in: ticketIds } }, select: { id: true, number: true } }),
        )
      : [];
    const numberById = new Map(tickets.map((t) => [t.id, t.number]));

    return rows.map((row) => this.formatFaq(row, numberById));
  }

  async createFaq(store: StoreContext, dto: CreateFaqDto) {
    if (dto.source_type === 'document' && !dto.document_id) {
      throw new BadRequestException('document_id is required when source_type is document');
    }
    const row = await this.db.forTenant(store.tenantId, async (tx) => {
      await mustBeInStore('assistant', [dto.assistant_id], (ids) =>
        tx.captain_assistants.count({ where: { id: { in: ids } } }),
      );
      await mustBeInStore('document', [dto.document_id], (ids) =>
        tx.captain_documents.count({ where: { id: { in: ids } } }),
      );
      return tx.captain_faqs.create({
        data: {
          tenant_id: store.tenantId,
          assistant_id: dto.assistant_id,
          question: dto.question.trim(),
          answer: dto.answer.trim(),
          status: dto.status ?? 'approved',
          source_type: dto.source_type ?? 'manual',
          document_id: dto.document_id ?? null,
          created_by_member_id: store.memberId,
          language: dto.language ?? 'en',
        },
        include: { tenant_members: { select: { users: { select: { name: true } } } } },
      });
    });
    if (row.status === 'approved') await this.sync.syncFaq(store.tenantId, row);
    return this.formatFaq(row, new Map());
  }

  async updateFaq(tenantId: string, id: string, dto: UpdateFaqDto) {
    const row = await this.db.forTenant(tenantId, (tx) =>
      tx.captain_faqs.update({
        where: { id },
        data: {
          ...(dto.question !== undefined ? { question: dto.question.trim() } : {}),
          ...(dto.answer !== undefined ? { answer: dto.answer.trim() } : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          updated_at: new Date(),
        },
        include: { tenant_members: { select: { users: { select: { name: true } } } } },
      }),
    );
    await this.sync.syncFaq(tenantId, row);
    return this.formatFaq(row, new Map());
  }

  async approveFaq(tenantId: string, id: string, dto: ApproveFaqDto) {
    const row = await this.db.forTenant(tenantId, (tx) =>
      tx.captain_faqs.update({
        where: { id },
        data: {
          status: 'approved',
          ...(dto.question !== undefined ? { question: dto.question.trim() } : {}),
          ...(dto.answer !== undefined ? { answer: dto.answer.trim() } : {}),
          updated_at: new Date(),
        },
        include: { tenant_members: { select: { users: { select: { name: true } } } } },
      }),
    );
    await this.sync.syncFaq(tenantId, row);
    return this.formatFaq(row, new Map());
  }

  // Schema CHECK allows ('approved', 'pending') only, so rejecting a pending suggestion deletes it.
  rejectFaq(tenantId: string, id: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      const existing = await tx.captain_faqs.findUnique({ where: { id }, select: { id: true, status: true } });
      if (!existing) throw new NotFoundException('FAQ not found');
      if (existing.status !== 'pending') {
        throw new BadRequestException('Only pending FAQ suggestions can be rejected');
      }
      await tx.captain_faqs.delete({ where: { id } });
      return { ok: true };
    });
  }

  async removeFaq(tenantId: string, id: string) {
    await this.db.forTenant(tenantId, (tx) => tx.captain_faqs.delete({ where: { id } }));
    await this.sync.deleteItem(tenantId, id);
    return { ok: true };
  }

  // ---------- Documents ----------

  listDocuments(tenantId: string, query: DocumentQueryDto) {
    return this.db.forTenant(tenantId, (tx) =>
      tx.captain_documents.findMany({
        where: {
          ...(query.assistant_id ? { assistant_id: query.assistant_id } : {}),
          ...(query.source_type ? { source_type: query.source_type } : {}),
          ...(query.sync_status ? { sync_status: query.sync_status } : {}),
        },
        orderBy: { updated_at: 'desc' },
      }),
    );
  }

  async createDocument(tenantId: string, dto: CreateDocumentDto) {
    if (dto.source_type === 'url') {
      const trimmed = dto.url?.trim() ?? '';
      if (!/^https?:\/\/\S+\.\S+/i.test(trimmed)) {
        throw new BadRequestException('A valid http(s) URL is required');
      }
    } else if (!dto.content?.trim()) {
      throw new BadRequestException('Document text content is required');
    }

    const row = await this.db.forTenant(tenantId, async (tx) => {
      await mustBeInStore('assistant', [dto.assistant_id], (ids) =>
        tx.captain_assistants.count({ where: { id: { in: ids } } }),
      );
      return tx.captain_documents.create({
        data: {
          tenant_id: tenantId,
          assistant_id: dto.assistant_id,
          name: dto.name?.trim() || (dto.source_type === 'url' ? dto.url!.trim() : 'Text note'),
          source_type: dto.source_type,
          url: dto.source_type === 'url' ? dto.url!.trim() : (dto.url?.trim() || 'Added manually'),
          content: dto.content?.trim() ?? '',
          sync_status: 'needs_update',
        },
      });
    });
    return this.sync.syncDocument(tenantId, row.id);
  }

  async uploadDocument(tenantId: string, dto: UploadDocumentDto, file: UploadedFileData) {
    const extOk = ALLOWED_EXTENSIONS.test(file.originalname);
    const mimeOk = ALLOWED_MIME_TYPES.has(file.mimetype);
    if (!extOk && !mimeOk) {
      throw new BadRequestException('Only PDF, TXT, and Markdown files are supported');
    }

    const isPdf = /\.pdf$/i.test(file.originalname) || file.mimetype === 'application/pdf';
    const textContent = isPdf ? '' : file.buffer.toString('utf8').trim();
    const storageKey = await this.storage.save(tenantId, file.originalname, file.buffer);
    const defaultName = file.originalname.replace(/\.(pdf|txt|md)$/i, '');

    const row = await this.db.forTenant(tenantId, async (tx) => {
      await mustBeInStore('assistant', [dto.assistant_id], (ids) =>
        tx.captain_assistants.count({ where: { id: { in: ids } } }),
      );
      return tx.captain_documents.create({
        data: {
          tenant_id: tenantId,
          assistant_id: dto.assistant_id,
          name: dto.name?.trim() || defaultName || file.originalname,
          source_type: isPdf ? 'pdf' : 'text',
          url: file.originalname,
          storage_key: storageKey,
          file_size_bytes: BigInt(file.size),
          content: textContent,
          sync_status: 'needs_update',
        },
      });
    });
    return this.sync.syncDocument(tenantId, row.id);
  }

  async refreshDocument(tenantId: string, id: string) {
    await this.db.forTenant(tenantId, (tx) =>
      tx.captain_documents.update({
        where: { id },
        data: { sync_status: 'needs_update', fail_reason: null, updated_at: new Date() },
      }),
    );
    return this.sync.syncDocument(tenantId, id, { reread: true });
  }

  async removeDocument(tenantId: string, id: string) {
    await this.db.forTenant(tenantId, (tx) => tx.captain_documents.delete({ where: { id } }));
    await this.sync.deleteItem(tenantId, id);
    return { ok: true };
  }

  resyncKnowledge(tenantId: string, assistantId?: string) {
    return this.sync.resyncStore(tenantId, assistantId);
  }

  searchKnowledge(tenantId: string, query: string, assistantId?: string) {
    return this.sync.searchKnowledge(tenantId, query, 5, assistantId);
  }

  private formatFaq(
    row: {
      id: string;
      tenant_id: string;
      assistant_id: string;
      question: string;
      answer: string;
      status: string;
      source_type: string;
      document_id: string | null;
      created_by_member_id: string | null;
      source_ticket_ids: string[];
      language: string;
      used_in_tickets: number;
      created_at: Date;
      updated_at: Date;
      tenant_members?: { users: { name: string } } | null;
    },
    numberById: Map<string, number>,
  ) {
    const { tenant_members, ...rest } = row;
    return {
      ...rest,
      created_by_name: tenant_members?.users.name ?? null,
      ticket_numbers: (row.source_ticket_ids ?? [])
        .map((id) => numberById.get(id))
        .filter((n): n is number => typeof n === 'number'),
    };
  }
}
