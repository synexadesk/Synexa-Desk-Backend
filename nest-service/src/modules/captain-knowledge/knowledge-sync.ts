import { Injectable, Logger } from '@nestjs/common';
import { FileStorage } from '../../common/file-storage';
import { isAllowedOutgoingUrl } from '../../common/public-url';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';

const SYNC_TIMEOUT_MS = 10_000;
const MAX_CONTENT_CHARS = 100_000;
const MAX_FAIL_CHARS = 300;

@Injectable()
export class KnowledgeSyncService {
  private readonly log = new Logger('KnowledgeSync');

  constructor(
    private readonly db: DatabaseService,
    private readonly storage: FileStorage,
  ) {}

  isEnabled(): boolean {
    return Boolean(env.aiServiceUrl && env.serviceToken);
  }

  async syncFaq(
    tenantId: string,
    faq: { id: string; assistant_id: string; question: string; answer: string; status: string },
  ): Promise<boolean> {
    if (faq.status !== 'approved') {
      await this.deleteItem(tenantId, faq.id);
      return false;
    }
    if (!this.isEnabled()) return false;

    const content = `Question: ${faq.question}\nAnswer: ${faq.answer}`;
    return this.postJson('/knowledge/index', {
      tenant_id: tenantId,
      doc_id: faq.id,
      content,
      metadata: { type: 'faq', title: faq.question, assistant_id: faq.assistant_id, status: 'approved' },
    });
  }

  async syncDocument(tenantId: string, docId: string) {
    const doc = await this.db.forTenant(tenantId, (tx) =>
      tx.captain_documents.findUnique({ where: { id: docId } }),
    );
    if (!doc) return null;

    if (!this.isEnabled()) return doc;

    await this.db.forTenant(tenantId, (tx) =>
      tx.captain_documents.update({
        where: { id: docId },
        data: { sync_status: 'updating', fail_reason: null, updated_at: new Date() },
      }),
    );

    try {
      const text = await this.extractDocumentText(doc);
      if (!text.trim()) throw new Error('No text content found in document');

      const indexed = await this.postJsonOrThrow('/knowledge/index', {
        tenant_id: tenantId,
        doc_id: doc.id,
        content: text,
        metadata: {
          type: 'document',
          title: doc.name || doc.url || 'Document',
          source_type: doc.source_type,
          assistant_id: doc.assistant_id,
        },
      });
      if (!indexed) throw new Error('Knowledge indexing failed');

      return await this.db.forTenant(tenantId, (tx) =>
        tx.captain_documents.update({
          where: { id: docId },
          data: {
            content: text,
            sync_status: 'updated',
            fail_reason: null,
            last_synced_at: new Date(),
            updated_at: new Date(),
          },
        }),
      );
    } catch (error) {
      const reason = this.shortError(error);
      this.log.warn(`Document sync failed (${docId}): ${reason}`);
      return await this.db.forTenant(tenantId, (tx) =>
        tx.captain_documents.update({
          where: { id: docId },
          data: { sync_status: 'failed', fail_reason: reason, updated_at: new Date() },
        }),
      );
    }
  }

  async deleteItem(tenantId: string, docId: string): Promise<void> {
    if (!this.isEnabled()) return;
    try {
      const url = `${this.baseUrl()}/knowledge/${encodeURIComponent(docId)}?tenant_id=${encodeURIComponent(tenantId)}`;
      const res = await fetch(url, {
        method: 'DELETE',
        headers: { 'x-service-token': env.serviceToken },
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
      if (!res.ok) this.log.warn(`Delete knowledge failed (${docId}): HTTP ${res.status}`);
    } catch (error) {
      this.log.warn(`Delete knowledge error (${docId}): ${this.shortError(error)}`);
    }
  }

  async resyncStore(tenantId: string, assistantId?: string) {
    const [faqs, docs] = await this.db.forTenant(tenantId, (tx) =>
      Promise.all([
        tx.captain_faqs.findMany({
          where: { status: 'approved', ...(assistantId ? { assistant_id: assistantId } : {}) },
          select: { id: true, assistant_id: true, question: true, answer: true, status: true },
        }),
        tx.captain_documents.findMany({
          where: assistantId ? { assistant_id: assistantId } : undefined,
          select: { id: true },
        }),
      ]),
    );

    if (!this.isEnabled()) {
      return {
        ok: true,
        enabled: false,
        faqs_synced: 0,
        documents_synced: 0,
        failed: 0,
      };
    }

    let faqsSynced = 0;
    let documentsSynced = 0;
    let failed = 0;

    for (const faq of faqs) {
      const ok = await this.syncFaq(tenantId, faq);
      if (ok) faqsSynced += 1;
      else failed += 1;
    }

    for (const doc of docs) {
      const updated = await this.syncDocument(tenantId, doc.id);
      if (updated?.sync_status === 'updated') documentsSynced += 1;
      else failed += 1;
    }

    return { ok: true, enabled: true, faqs_synced: faqsSynced, documents_synced: documentsSynced, failed };
  }

  /** assistantId: only that assistant's FAQs and documents (each assistant has its own knowledge); none = the whole store */
  async searchKnowledge(tenantId: string, query: string, topK = 5, assistantId?: string) {
    if (!query.trim()) return [];
    if (this.isEnabled()) {
      try {
        const res = await fetch(`${this.baseUrl()}/knowledge/search`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-service-token': env.serviceToken },
          body: JSON.stringify({ tenant_id: tenantId, query, top_k: topK, assistant_id: assistantId }),
          signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
        });
        if (res.ok) {
          const data = (await res.json()) as { results?: unknown[] };
          return data.results ?? [];
        }
      } catch (error) {
        this.log.warn(`AI search fallback to DB: ${this.shortError(error)}`);
      }
    }

    // DB fallback: only approved FAQs + documents
    const faqs = await this.db.forTenant(tenantId, (tx) =>
      tx.captain_faqs.findMany({
        where: {
          status: 'approved',
          ...(assistantId ? { assistant_id: assistantId } : {}),
          OR: [
            { question: { contains: query, mode: 'insensitive' } },
            { answer: { contains: query, mode: 'insensitive' } },
          ],
        },
        take: topK,
      }),
    );
    return faqs.map((f) => ({ source_id: f.id, title: f.question, content: f.answer, score: 1 }));
  }

  private async extractDocumentText(doc: {
    source_type: string;
    url: string | null;
    storage_key: string | null;
    content: string;
  }): Promise<string> {
    if (doc.content.trim()) return doc.content.slice(0, MAX_CONTENT_CHARS);

    if (doc.source_type === 'url' && doc.url) {
      if (!env.allowPrivateWebhookUrls && !(await isAllowedOutgoingUrl(doc.url))) {
        throw new Error('Document URL is not a public web address');
      }
      const res = await fetch(doc.url, { signal: AbortSignal.timeout(SYNC_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching URL`);
      const html = await res.text();
      return this.stripHtml(html).slice(0, MAX_CONTENT_CHARS);
    }

    if (doc.source_type === 'pdf' && doc.storage_key) {
      const bytes = await this.storage.read(doc.storage_key);
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), doc.url || 'document.pdf');
      const res = await fetch(`${this.baseUrl()}/parse`, {
        method: 'POST',
        headers: { 'x-service-token': env.serviceToken },
        body: form,
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { detail?: string } | null;
        throw new Error(body?.detail || 'Could not read text from this file');
      }
      const parsed = (await res.json()) as { text?: string };
      const text = (parsed.text ?? '').trim();
      if (!text) throw new Error('Could not read text from this file');
      return text.slice(0, MAX_CONTENT_CHARS);
    }

    return '';
  }

  private stripHtml(raw: string): string {
    return raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private async postJson(path: string, body: unknown): Promise<boolean> {
    try {
      return await this.postJsonOrThrow(path, body);
    } catch (error) {
      this.log.warn(`Knowledge sync ${path} failed: ${this.shortError(error)}`);
      return false;
    }
  }

  private async postJsonOrThrow(path: string, body: unknown): Promise<boolean> {
    const res = await fetch(`${this.baseUrl()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-service-token': env.serviceToken },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`AI service HTTP ${res.status}`);
    return true;
  }

  private baseUrl(): string {
    return env.aiServiceUrl.replace(/\/$/, '');
  }

  private shortError(err: unknown): string {
    const msg = err instanceof Error ? err.message : String(err);
    return msg.replace(/\s+/g, ' ').slice(0, MAX_FAIL_CHARS);
  }
}
