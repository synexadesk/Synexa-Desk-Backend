import { Injectable, Logger } from '@nestjs/common';
import { FileStorage } from '../../common/file-storage';
import { isAllowedOutgoingUrl } from '../../common/public-url';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';

const SYNC_TIMEOUT_MS = 10_000;
const PARSE_TIMEOUT_MS = 240_000; // the LLM reads a PDF page by page: a long one takes a minute or more
const CHUNK_TIMEOUT_MS = 60_000; // a long document gets many embeddings
const RRF_K = 60; // reciprocal rank fusion: score = 1 / (60 + rank) in each list
const MIN_SIMILARITY = 0.2; // a chunk found by meaning must be at least this close (cosine)
const MIN_SCENARIO_SIMILARITY = 0.35; // a scenario must fit the situation much better: weak matches only cost an LLM call

export type ChunkKind = 'faq' | 'document' | 'scenario';
export interface KnowledgeHit {
  chunk_id: string;
  source_id: string;
  kind: ChunkKind;
  source_type: string;
  title: string;
  heading: string;
  content: string;
  score: number;
  similarity: number | null;
}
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
    await this.saveChunks(tenantId, { kind: 'faq', sourceId: faq.id, assistantId: faq.assistant_id, sourceType: 'faq', title: faq.question, content }).catch((e) =>
      this.log.warn(`FAQ chunks (${faq.id}): ${this.shortError(e)}`),
    );
    return this.postJson('/knowledge/index', {
      tenant_id: tenantId,
      doc_id: faq.id,
      content,
      metadata: { type: 'faq', title: faq.question, assistant_id: faq.assistant_id, status: 'approved' },
    });
  }

  // reread: the Refresh button reads the source again (a web page is fetched again, a PDF is parsed again).
  // Without it the saved text is used, so a resync does not pay for reading every PDF again.
  async syncDocument(tenantId: string, docId: string, opts: { reread?: boolean } = {}) {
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
      const text = await this.extractDocumentText(doc, opts.reread === true);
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
      // v2 chunks: a problem here never fails the document (the old index above already has it)
      await this.saveChunks(tenantId, { kind: 'document', sourceId: doc.id, assistantId: doc.assistant_id, sourceType: doc.source_type, title: doc.name || doc.url || 'Document', content: text }).catch((e) =>
        this.log.warn(`Document chunks (${doc.id}): ${this.shortError(e)}`),
      );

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
    await this.deleteChunks(tenantId, docId).catch((e) => this.log.warn(`Delete chunks (${docId}): ${this.shortError(e)}`));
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
    const scenarios = await this.db.forTenant(tenantId, (tx) =>
      tx.captain_scenarios.findMany({ where: assistantId ? { assistant_id: assistantId } : undefined }),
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

    let scenariosSynced = 0;
    for (const scenario of scenarios) {
      if (await this.syncScenario(tenantId, scenario)) scenariosSynced += 1;
    }

    return { ok: true, enabled: true, faqs_synced: faqsSynced, documents_synced: documentsSynced, scenarios_synced: scenariosSynced, failed };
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

  /** v2: a scenario is searched by its title + description (the situation); its instruction comes from the assistant's setup */
  async syncScenario(tenantId: string, scenario: { id: string; assistant_id: string; title: string; description: string; enabled: boolean }): Promise<boolean> {
    if (!scenario.enabled) {
      await this.deleteChunks(tenantId, scenario.id).catch(() => undefined);
      return false;
    }
    if (!this.isEnabled()) return false;
    try {
      await this.saveChunks(tenantId, { kind: 'scenario', sourceId: scenario.id, assistantId: scenario.assistant_id, sourceType: 'scenario', title: scenario.title, content: `${scenario.title}\n${scenario.description}` });
      return true;
    } catch (e) {
      this.log.warn(`Scenario chunks (${scenario.id}): ${this.shortError(e)}`);
      return false;
    }
  }

  /** v2: the AI service cuts the text into chunks and embeds them; the old chunks of this source are replaced */
  async saveChunks(tenantId: string, src: { kind: ChunkKind; sourceId: string; assistantId: string; sourceType: string; title: string; content: string }): Promise<number> {
    const res = await fetch(`${this.baseUrl()}/knowledge/chunk`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-service-token': env.serviceToken },
      body: JSON.stringify({ kind: src.kind, content: src.content, title: src.title }),
      signal: AbortSignal.timeout(CHUNK_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`AI service HTTP ${res.status} on /knowledge/chunk`);
    const data = (await res.json()) as { chunks?: { index: number; heading: string; content: string; embedding: number[] | null }[] };
    const chunks = data.chunks ?? [];
    await this.db.forTenant(tenantId, async (tx) => {
      await tx.$executeRaw`DELETE FROM knowledge_chunks WHERE source_id = ${src.sourceId}::uuid`;
      for (const c of chunks) {
        const vector = c.embedding?.length ? `[${c.embedding.join(',')}]` : null;
        await tx.$executeRaw`
          INSERT INTO knowledge_chunks (tenant_id, assistant_id, kind, source_id, source_type, title, heading, chunk_index, content, embedding)
          VALUES (${tenantId}::uuid, ${src.assistantId}::uuid, ${src.kind}, ${src.sourceId}::uuid, ${src.sourceType}, ${src.title.slice(0, 500)},
                  ${(c.heading ?? '').slice(0, 300)}, ${c.index}, ${c.content}, ${vector}::vector)`;
      }
    });
    return chunks.length;
  }

  async deleteChunks(tenantId: string, sourceId: string): Promise<void> {
    await this.db.forTenant(tenantId, (tx) => tx.$executeRaw`DELETE FROM knowledge_chunks WHERE source_id = ${sourceId}::uuid`);
  }

  /**
   * v2 hybrid search (K1 and S): the closest chunks by meaning (pgvector) and by words (full-text), merged with reciprocal rank fusion.
   * Only this assistant's chunks of the kinds asked for. Without an embedding it is a keyword search only.
   */
  async hybridSearch(tenantId: string, q: { assistantId: string; query: string; embedding?: number[] | null; kinds: ChunkKind[]; topK: number }): Promise<KnowledgeHit[]> {
    const words = (q.query.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).slice(0, 24);
    const tsQuery = words.join(' | ');
    const vector = q.embedding?.length ? `[${q.embedding.join(',')}]` : null;
    const limit = Math.max(q.topK * 4, 20);
    const kinds = q.kinds.length ? q.kinds : (['faq', 'document'] as ChunkKind[]);
    return this.db.forTenant(tenantId, async (tx) => {
      const semantic: { id: string; similarity: number }[] = vector
        ? await tx.$queryRaw`
            SELECT id, 1 - (embedding <=> ${vector}::vector) AS similarity FROM knowledge_chunks
            WHERE assistant_id = ${q.assistantId}::uuid AND kind = ANY(${kinds}::text[]) AND embedding IS NOT NULL
            ORDER BY embedding <=> ${vector}::vector LIMIT ${limit}`
        : [];
      const keyword: { id: string }[] = tsQuery
        ? await tx.$queryRaw`
            SELECT id FROM knowledge_chunks
            WHERE assistant_id = ${q.assistantId}::uuid AND kind = ANY(${kinds}::text[]) AND search @@ to_tsquery('english', ${tsQuery})
            ORDER BY ts_rank(search, to_tsquery('english', ${tsQuery})) DESC LIMIT ${limit}`
        : [];

      const scores = new Map<string, { score: number; similarity: number | null }>();
      const scenariosOnly = kinds.length === 1 && kinds[0] === 'scenario';
      const minSimilarity = scenariosOnly ? MIN_SCENARIO_SIMILARITY : MIN_SIMILARITY;
      semantic.forEach((row, i) => {
        if (Number(row.similarity) < minSimilarity) return;
        scores.set(row.id, { score: 1 / (RRF_K + i + 1), similarity: Number(row.similarity) });
      });
      // A scenario is matched by meaning only (when there is an embedding); a shared word alone is not enough
      (scenariosOnly && vector ? [] : keyword).forEach((row, i) => {
        const prev = scores.get(row.id) ?? { score: 0, similarity: null };
        scores.set(row.id, { score: prev.score + 1 / (RRF_K + i + 1), similarity: prev.similarity });
      });
      const best = [...scores.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, q.topK);
      if (!best.length) return [];
      const rows = await tx.knowledge_chunks.findMany({
        where: { id: { in: best.map(([id]) => id) } },
        select: { id: true, source_id: true, kind: true, source_type: true, title: true, heading: true, content: true },
      });
      const byId = new Map(rows.map((r) => [r.id, r]));
      return best
        .filter(([id]) => byId.has(id))
        .map(([id, s]) => {
          const r = byId.get(id)!;
          return { chunk_id: id, source_id: r.source_id, kind: r.kind as ChunkKind, source_type: r.source_type, title: r.title, heading: r.heading, content: r.content, score: Number(s.score.toFixed(5)), similarity: s.similarity };
        });
    });
  }

  private async extractDocumentText(doc: {
    source_type: string;
    url: string | null;
    storage_key: string | null;
    content: string;
  }, reread = false): Promise<string> {
    const hasSource = (doc.source_type === 'url' && !!doc.url) || (doc.source_type === 'pdf' && !!doc.storage_key);
    // A typed text has no other source: its saved content is the document. A failed re-read keeps the old text and chunks.
    if (doc.content.trim() && !(reread && hasSource)) return doc.content.slice(0, MAX_CONTENT_CHARS);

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
        signal: AbortSignal.timeout(PARSE_TIMEOUT_MS),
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
