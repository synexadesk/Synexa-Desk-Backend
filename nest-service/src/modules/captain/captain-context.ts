import { captain_assistants, contacts, inboxes, tenants, tickets } from '@prisma/client';
import { Tx } from '../../database/database.service';

export const MAX_HISTORY_MESSAGES = 10;
export const MAX_MESSAGE_CHARS = 1000;

const CARD_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const GROUPED_16_RE = /^\d{4}([ -])\d{4}\1\d{4}\1\d{4}$/;
const SECRET_FIELD_RE = /(\b(?:password|passcode|pin|cvv|cvc|otp|secret(?:\s+key)?)\b\s*(?:is|=|:)\s*)([^\s,;]+)/gi;
// A bank account: an IBAN (PK36SCBL0000001123456702), or the number after "account number / a/c no / IBAN"
const IBAN_RE = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
const ACCOUNT_FIELD_RE = /(\b(?:account|acct|a\/c)\s*(?:no\.?|number|#)?\s*(?:is|=|:)?\s*)(\d[\d -]{7,}\d)/gi;

function passesLuhn(digits: string): boolean {
  let total = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    total += n;
  }
  return total % 10 === 0;
}

export function maskSensitiveText(text: string): string {
  if (!text) return '';
  const maskedCards = text.replace(CARD_RE, (raw) => {
    const digits = raw.replace(/[ -]/g, '');
    return GROUPED_16_RE.test(raw) || passesLuhn(digits) ? '[MASKED_CARD]' : raw;
  });
  return maskedCards
    .replace(IBAN_RE, (raw) => (/\d{6,}/.test(raw.replace(/ /g, '')) ? '[MASKED_ACCOUNT]' : raw))
    .replace(ACCOUNT_FIELD_RE, '$1[MASKED_ACCOUNT]')
    .replace(SECRET_FIELD_RE, '$1[MASKED_SECRET]');
}

export function trimMessageText(text: string): string {
  const cleaned = maskSensitiveText(text).trim();
  return cleaned.length > MAX_MESSAGE_CHARS ? `${cleaned.slice(0, MAX_MESSAGE_CHARS - 3)}...` : cleaned;
}

export async function buildCaptainContext(
  tx: Tx,
  params: {
    runId: string;
    tenant: tenants;
    assistant: captain_assistants;
    inbox: inboxes;
    ticket: tickets;
    contact: contacts | null;
    labels: string[];
  },
) {
  const { runId, tenant, assistant, inbox, ticket, contact, labels } = params;

  const [rules, scenarios, tools, recentMessages] = await Promise.all([
    tx.captain_rules.findMany({ where: { assistant_id: assistant.id }, orderBy: { position: 'asc' } }),
    tx.captain_scenarios.findMany({ where: { assistant_id: assistant.id, enabled: true }, orderBy: { position: 'asc' } }),
    // Select only safe metadata for the AI; never keys, headers, or endpoint URLs.
    tx.captain_tools.findMany({
      where: { assistant_id: assistant.id, enabled: true },
      select: { id: true, name: true, description: true, parameters: true, require_email_verification: true },
      orderBy: { name: 'asc' },
    }),
    tx.messages.findMany({
      where: { ticket_id: ticket.id, kind: { in: ['incoming', 'outgoing'] } },
      orderBy: { created_at: 'desc' },
      take: MAX_HISTORY_MESSAGES,
    }),
  ]);

  // The customer's emails (the one they write from first): can orders be looked up now, or must we ask which email?
  const saved = contact ? await tx.contact_emails.findMany({ where: { contact_id: contact.id }, orderBy: { created_at: 'asc' } }) : [];
  const emails = saved.map((r) => r.email);
  const main = contact?.email?.toLowerCase();
  if (main && !emails.includes(main)) emails.unshift(main);
  const chosen = saved.find((r) => r.default_chosen)?.email;

  // No Shopify connected = no order can be looked up, so the AI must not ask for order numbers
  const shopify = await tx.integrations.findUnique({ where: { tenant_id_app_id: { tenant_id: tenant.id, app_id: 'shopify' } }, select: { credentials_encrypted: true } });

  const attrs = ((contact?.custom_attributes ?? {}) as Record<string, unknown>) || {};
  const emailVerified = Boolean(contact?.email && (attrs.email_verified === true || inbox.channel_type === 'email'));
  const orderedHistory = [...recentMessages].reverse();

  return {
    run_id: runId,
    store: { id: tenant.id, name: tenant.name, orders_enabled: !!shopify?.credentials_encrypted },
    assistant: {
      id: assistant.id,
      name: assistant.name,
      instructions: assistant.instructions,
      guidelines: rules.filter((r) => r.kind === 'guideline').map((r) => r.content),
      guardrails: rules.filter((r) => r.kind === 'guardrail').map((r) => r.content),
      scenarios: scenarios.map((s) => ({ id: s.id, title: s.title, description: s.description, instruction: s.instruction })),
      tools: tools.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        parameters: Array.isArray(t.parameters) ? t.parameters : [],
        require_email_verification: t.require_email_verification,
      })),
      review_on: assistant.review_enabled,
      // order actions the AI may SUGGEST (a person approves): only when switched on for this assistant
      suggest_cancel_order: assistant.cancel_order_mode === 'approval',
      suggest_refund_order: assistant.refund_order_mode === 'approval',
    },
    ticket: {
      id: ticket.id,
      channel: inbox.channel_type,
      status: ticket.status,
      labels,
    },
    contact: {
      id: contact?.id ?? undefined,
      name: contact?.name ?? '',
      email: contact?.email ?? undefined,
      // ready = the order can be looked up (one email, or a default the customer chose); ask = several emails, none chosen; none = no email yet
      email_state: chosen || emails.length === 1 ? 'ready' : emails.length > 1 ? 'ask' : 'none',
      emails: emails.map((e, i) => ({ n: i + 1, email: e, default: e === chosen })),
      language: tenant.language,
      email_verified: emailVerified,
    },
    history: orderedHistory.map((m) => ({
      from: m.sender_type === 'contact' ? 'customer' : m.sender_type === 'assistant' ? 'assistant' : 'agent',
      text: trimMessageText(m.content),
    })),
  };
}

// ---------- v2: the context of the new AI flow ----------
export const V2_HISTORY_MESSAGES = 5; // the last 5 messages before the new ones go in full; older ones only as the chat summary
export const V2_MAX_NEW_MESSAGES = 6; // the customer's new pieces joined in one run (the 2.5 s wait)
export const V2_MAX_MESSAGE_CHARS = 4000; // no 1000-character cut any more; a very long email is still kept to this
export const STRIKE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface Strike {
  reason: string;
  at: string;
}

function cleanForAi(text: string): string {
  const masked = maskSensitiveText(text ?? '').trim();
  return masked.length > V2_MAX_MESSAGE_CHARS ? `${masked.slice(0, V2_MAX_MESSAGE_CHARS - 3)}...` : masked;
}

/** The facts saved on the ticket for the AI (order number and email, what it is waiting for, counters) */
export function ticketFacts(ticket: tickets): Record<string, unknown> {
  const attrs = (ticket.custom_attributes ?? {}) as Record<string, unknown>;
  const facts = { ...((attrs.ticket_facts as Record<string, unknown>) ?? {}) };
  if (!facts.order_number && ticket.order_number) facts.order_number = ticket.order_number;
  return facts;
}

/** This customer's strikes (injection, spam, off-topic) in the last 24 hours */
export function recentStrikes(contact: contacts | null, now = Date.now()): Strike[] {
  const attrs = (contact?.custom_attributes ?? {}) as Record<string, unknown>;
  const list = Array.isArray(attrs.ai_strikes) ? (attrs.ai_strikes as Strike[]) : [];
  return list.filter((s) => s && typeof s.at === 'string' && now - Date.parse(s.at) < STRIKE_WINDOW_MS);
}

function attachmentLine(a: { file_name: string; content_type: string; ai_summary: string | null }): string {
  const kind = a.content_type.startsWith('image/') ? 'image' : a.content_type === 'application/pdf' ? 'pdf' : 'file';
  return `[${kind}: ${a.file_name}${a.ai_summary ? ` · ${maskSensitiveText(a.ai_summary)}` : ''}]`;
}

/** messageId: the customer message this run answers (the newest one). The new messages are every customer message since the previous run. */
export async function buildCaptainContextV2(tx: Tx, params: Parameters<typeof buildCaptainContext>[1], messageId?: string) {
  const base = await buildCaptainContext(tx, params);
  const { ticket, contact } = params;
  const [recent, customerCount, waitingCards, previousRun] = await Promise.all([
    tx.messages.findMany({
      where: { ticket_id: ticket.id, kind: { in: ['incoming', 'outgoing'] } },
      orderBy: { created_at: 'desc' },
      take: V2_HISTORY_MESSAGES + V2_MAX_NEW_MESSAGES + 10,
      select: { id: true, content: true, sender_type: true, kind: true, created_at: true },
    }),
    tx.messages.count({ where: { ticket_id: ticket.id, kind: 'incoming', sender_type: 'contact' } }),
    tx.ai_action_proposals.count({ where: { ticket_id: ticket.id, status: 'waiting' } }),
    tx.captain_runs.findFirst({
      where: { ticket_id: ticket.id, message_id: messageId ? { not: messageId } : { not: null } },
      orderBy: { created_at: 'desc' },
      select: { messages: { select: { created_at: true } } },
    }),
  ]);
  const ordered = [...recent].reverse();
  const since = previousRun?.messages?.created_at ?? null;
  // The new messages: the customer's messages since the previous run (the pieces of one thought, also ones that came in during a run);
  // with no run yet, the customer's messages after our last reply
  let fresh: typeof ordered;
  if (since) {
    fresh = ordered.filter((m) => m.sender_type === 'contact' && m.created_at > since).slice(-V2_MAX_NEW_MESSAGES);
  } else {
    let cut = ordered.length;
    while (cut > 0 && ordered[cut - 1].sender_type === 'contact' && ordered.length - cut < V2_MAX_NEW_MESSAGES) cut -= 1;
    fresh = ordered.slice(cut);
  }
  if (messageId && !fresh.some((m) => m.id === messageId)) {
    const target = ordered.find((m) => m.id === messageId);
    if (target) fresh = [...fresh, target].slice(-V2_MAX_NEW_MESSAGES);
  }
  const freshIds = new Set(fresh.map((m) => m.id));
  const before = ordered.filter((m) => !freshIds.has(m.id)).slice(-V2_HISTORY_MESSAGES);
  const attachments = fresh.length
    ? await tx.message_attachments.findMany({ where: { message_id: { in: fresh.map((m) => m.id) } }, select: { file_name: true, content_type: true, ai_summary: true }, orderBy: { created_at: 'asc' } })
    : [];
  const attrs = (ticket.custom_attributes ?? {}) as Record<string, unknown>;
  const facts = ticketFacts(ticket);
  if (waitingCards > 0) facts.waiting_card = true;

  return {
    ...base,
    pipeline: 'v2',
    history: before.map((m) => ({ from: m.sender_type === 'contact' ? 'customer' : m.sender_type === 'assistant' ? 'assistant' : 'agent', text: cleanForAi(m.content) })),
    new_messages: fresh.map((m) => cleanForAi(m.content)).filter(Boolean),
    // the run is saved under the newest of these, so a run already waiting for one of them sees it was answered and stops
    new_message_ids: fresh.map((m) => m.id),
    attachments: attachments.map(attachmentLine),
    chat_summary: typeof attrs.chat_summary === 'string' ? maskSensitiveText(attrs.chat_summary) : '',
    ticket_facts: facts,
    strikes: recentStrikes(contact).map((s) => ({ reason: s.reason, at: s.at })),
    customer_message_count: customerCount,
  };
}
