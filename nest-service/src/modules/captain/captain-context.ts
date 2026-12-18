import { captain_assistants, contacts, inboxes, tenants, tickets } from '@prisma/client';
import { maskEmail } from '../contact-emails/contact-emails.service';
import { Tx } from '../../database/database.service';

export const MAX_HISTORY_MESSAGES = 10;
export const MAX_MESSAGE_CHARS = 1000;

const CARD_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const GROUPED_16_RE = /^\d{4}([ -])\d{4}\1\d{4}\1\d{4}$/;
const SECRET_FIELD_RE = /(\b(?:password|passcode|pin|cvv|cvc|otp|secret(?:\s+key)?)\b\s*(?:is|=|:)\s*)([^\s,;]+)/gi;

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
  return maskedCards.replace(SECRET_FIELD_RE, '$1[MASKED_SECRET]');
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

  const attrs = ((contact?.custom_attributes ?? {}) as Record<string, unknown>) || {};
  const emailVerified = Boolean(contact?.email && (attrs.email_verified === true || inbox.channel_type === 'email'));
  const orderedHistory = [...recentMessages].reverse();

  return {
    run_id: runId,
    store: { id: tenant.id, name: tenant.name },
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
      emails: emails.map((e, i) => ({ n: i + 1, email: maskEmail(e), default: e === chosen })),
      language: tenant.language,
      email_verified: emailVerified,
    },
    history: orderedHistory.map((m) => ({
      from: m.sender_type === 'contact' ? 'customer' : m.sender_type === 'assistant' ? 'assistant' : 'agent',
      text: trimMessageText(m.content),
    })),
  };
}
