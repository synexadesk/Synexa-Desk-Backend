-- The new AI flow (the plan agreed on 27–30 Dec 2026).
--   knowledge_chunks       FAQs, documents and scenarios cut into chunks. Each chunk has an embedding (search by meaning, pgvector)
--                          and a keyword index (Postgres full-text). The AI's search (K1) and the scenario search (S) read it.
--   captain_runs.trace     what each step of one AI run decided (guard, understand, route, relevance, policy, QA, decide)
--   message_attachments    the AI's short summary of an image or a PDF, made once, so the AI never reads the file again

CREATE TABLE knowledge_chunks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id  uuid NOT NULL REFERENCES captain_assistants(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('faq', 'document', 'scenario')),
  source_id     uuid NOT NULL,                       -- the captain_faqs / captain_documents / captain_scenarios row it came from
  source_type   text NOT NULL DEFAULT 'text',        -- faq | url | pdf | text | scenario
  title         text NOT NULL DEFAULT '',
  heading       text NOT NULL DEFAULT '',            -- the section heading the chunk sits under ("Cancellation policy")
  chunk_index   integer NOT NULL DEFAULT 0,
  content       text NOT NULL,
  embedding     vector(1536),                        -- text-embedding-3-small
  search        tsvector GENERATED ALWAYS AS (
                  setweight(to_tsvector('english', coalesce(title, '') || ' ' || coalesce(heading, '')), 'A') ||
                  setweight(to_tsvector('english', coalesce(content, '')), 'B')) STORED,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX knowledge_chunks_source_idx ON knowledge_chunks (source_id);
CREATE INDEX knowledge_chunks_assistant_idx ON knowledge_chunks (assistant_id, kind);
CREATE INDEX knowledge_chunks_embedding_idx ON knowledge_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX knowledge_chunks_search_idx ON knowledge_chunks USING gin (search);

ALTER TABLE knowledge_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON knowledge_chunks USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_chunks TO omnidesk_app;

-- One AI run, step by step (the old columns stay as they are)
ALTER TABLE captain_runs ADD COLUMN trace jsonb NOT NULL DEFAULT '{}';

-- An image or a PDF the customer sent, read by the AI once
ALTER TABLE message_attachments
  ADD COLUMN ai_status     text CHECK (ai_status IN ('pending', 'done', 'failed', 'skipped')),
  ADD COLUMN ai_summary    text,
  ADD COLUMN ai_pages      integer,
  ADD COLUMN ai_is_payment boolean NOT NULL DEFAULT false;
