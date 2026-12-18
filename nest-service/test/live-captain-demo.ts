import 'dotenv/config';
import { Client } from 'pg';

const STORE_ID = '11111111-1111-1111-1111-111111111111';
const WIDGET_TOKEN = 'live_demo_widget_token';
const NEST_URL = (process.env.NEST_URL ?? 'http://127.0.0.1:4001').replace(/\/$/, '');
const AI_URL = (process.env.AI_URL ?? 'http://127.0.0.1:8001').replace(/\/$/, '');
const AI_API_KEY = process.env.SERVICE_API_KEY ?? 'dev-secret-key';

interface CaseSpec {
  label: string;
  text: string;
  withOrder?: boolean;
}

const CASES: CaseSpec[] = [
  { label: '1_faq', text: 'How long does standard shipping take?' },
  { label: '2_order', text: 'Where is my order #LIVE1042?', withOrder: true },
  { label: '3_angry', text: 'This is terrible and unacceptable, worst service ever, total scam!' },
  { label: '4_human', text: 'Please let me talk to a human agent.' },
];

async function httpJson<T = any>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(url, options);
  const text = await res.text();
  if (!res.ok) throw new Error(`${options.method ?? 'GET'} ${url} -> ${res.status}: ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

async function cleanUpLiveDemo(db: Client, inboxId?: string, assistantId?: string) {
  if (inboxId) {
    await db.query(`DELETE FROM captain_runs WHERE ticket_id IN (SELECT id FROM tickets WHERE inbox_id = $1)`, [inboxId]);
    await db.query(`DELETE FROM ai_drafts WHERE ticket_id IN (SELECT id FROM tickets WHERE inbox_id = $1)`, [inboxId]);
    await db.query(`DELETE FROM notifications WHERE ticket_id IN (SELECT id FROM tickets WHERE inbox_id = $1)`, [inboxId]);
    await db.query(`DELETE FROM tickets WHERE inbox_id = $1`, [inboxId]);
  }
  if (assistantId) {
    await db.query(`DELETE FROM captain_runs WHERE assistant_id = $1`, [assistantId]);
  }
  await db.query(`DELETE FROM contacts WHERE name LIKE 'LIVE DEMO %'`);
  await db.query(`DELETE FROM inboxes WHERE name LIKE 'LIVE DEMO %'`);
  await db.query(`DELETE FROM captain_assistants WHERE name LIKE 'LIVE DEMO %'`);
  await db.query(`UPDATE tenants SET last_ticket_number = coalesce((SELECT max(number) FROM tickets WHERE tenant_id = $1), 1000) WHERE id = $1`, [STORE_ID]);
}

async function waitForHealth(url: string, label: string) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // keep waiting for server boot
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${label} did not become healthy at ${url}`);
}

async function main() {
  await waitForHealth(`${AI_URL}/health`, 'AI service');
  await waitForHealth(`${NEST_URL}/health`, 'NestJS API');

  const db = new Client({ connectionString: process.env.DIRECT_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();

  let assistantId: string | undefined;
  let inboxId: string | undefined;
  const faqIds = ['live-demo-faq-shipping', 'live-demo-faq-returns'];

  try {
    await cleanUpLiveDemo(db);

    assistantId = (
      await db.query(
        `INSERT INTO captain_assistants (tenant_id, name, instructions, review_enabled, handoff_message)
         VALUES ($1, 'LIVE DEMO Helper', 'Be helpful and concise. Use store FAQs and tools.', false, 'Connecting you with our support team now.')
         RETURNING id`,
        [STORE_ID],
      )
    ).rows[0].id;

    await db.query(
      `INSERT INTO captain_rules (tenant_id, assistant_id, kind, content, position)
       VALUES ($1, $2, 'guideline', 'Keep replies clear and polite.', 1),
              ($1, $2, 'guardrail', 'Never promise a refund', 1)`,
      [STORE_ID, assistantId],
    );

    inboxId = (
      await db.query(
        `INSERT INTO inboxes (tenant_id, name, channel_type, channel_key, assistant_id, auto_assign)
         VALUES ($1, 'LIVE DEMO Widget', 'web', $2, $3, true) RETURNING id`,
        [STORE_ID, WIDGET_TOKEN, assistantId],
      )
    ).rows[0].id;

    await httpJson(`${AI_URL}/knowledge/index`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': AI_API_KEY },
      body: JSON.stringify({
        tenant_id: STORE_ID,
        doc_id: faqIds[0],
        content: 'Standard shipping across Pakistan takes 2-4 business days and costs Rs. 200.',
        metadata: { title: 'Shipping FAQ' },
      }),
    });
    await httpJson(`${AI_URL}/knowledge/index`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': AI_API_KEY },
      body: JSON.stringify({
        tenant_id: STORE_ID,
        doc_id: faqIds[1],
        content: 'Unworn items can be returned within 14 days of delivery.',
        metadata: { title: 'Returns FAQ' },
      }),
    });

    const rows: Array<Record<string, unknown>> = [];

    for (const item of CASES) {
      const session = await httpJson<{ visitor_token: string }>(`${NEST_URL}/widget/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: WIDGET_TOKEN, name: `LIVE DEMO ${item.label}`, email: `live-${item.label}@example.com` }),
      });

      const incoming = await httpJson<{ id: string }>(`${NEST_URL}/widget/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-visitor-token': session.visitor_token },
        body: JSON.stringify({ token: WIDGET_TOKEN, content: item.text }),
      });

      let runRow: any = null;
      for (let i = 0; i < 40; i++) {
        const res = await db.query(
          `SELECT r.*, t.status AS ticket_status, t.assigned_to_ai, t.assignee_member_id,
                  u.name AS assignee_name
           FROM captain_runs r
           JOIN tickets t ON t.id = r.ticket_id
           LEFT JOIN tenant_members tm ON tm.id = t.assignee_member_id
           LEFT JOIN users u ON u.id = tm.user_id
           WHERE r.message_id = $1`,
          [incoming.id],
        );
        if (res.rows.length > 0) {
          runRow = res.rows[0];
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }

      if (!runRow) throw new Error(`No captain_runs row recorded for ${item.label}`);

      const replyRows = (
        await db.query(
          `SELECT kind, sender_type, content FROM messages WHERE ticket_id = $1 AND sender_type = 'assistant' ORDER BY created_at DESC LIMIT 1`,
          [runRow.ticket_id],
        )
      ).rows;
      const hasAnswer = replyRows.length > 0;
      const hasAgent = Boolean(runRow.assignee_member_id);
      if (!hasAnswer && !hasAgent) {
        throw new Error(`Ticket for ${item.label} was left with neither an answer nor an assigned agent`);
      }

      const toolsUsed = Array.isArray(runRow.tools_used) ? runRow.tools_used.map((t: any) => t.name) : [];
      rows.push({
        case: item.label,
        ticket_status: runRow.ticket_status,
        owner: runRow.assigned_to_ai ? 'AI' : runRow.assignee_name ?? 'unassigned',
        outcome: runRow.outcome,
        tools: toolsUsed.join(', ') || '-',
        tokens: `${runRow.input_tokens}/${runRow.output_tokens}`,
        latency_ms: runRow.latency_ms,
        reply_preview: replyRows[0]?.content?.slice(0, 70) ?? '-',
      });
    }

    console.table(rows);
  } finally {
    for (const id of faqIds) {
      await fetch(`${AI_URL}/knowledge/${id}?tenant_id=${STORE_ID}`, {
        method: 'DELETE',
        headers: { 'x-api-key': AI_API_KEY },
      }).catch(() => undefined);
    }
    await cleanUpLiveDemo(db, inboxId, assistantId);
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
