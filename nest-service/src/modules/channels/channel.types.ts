import { IncomingFile } from './incoming-files';
// The simple shapes every channel is turned into. The rest of the code (contacts, tickets, sockets)
// only knows these, never the provider's own format.

/** One message a customer sent us */
export interface IncomingMessage {
  sourceId: string; // who wrote, inside that channel: phone number, Instagram user id, email address…
  name?: string; // the customer's name, if the provider gives it
  email?: string;
  phone?: string;
  avatarUrl?: string; // the customer's profile picture, if the provider gives it
  profileChecked?: boolean; // we already asked the provider for the name and picture
  text: string;
  externalId?: string; // the provider's id for this message (stops duplicates)
  subject?: string; // email only
  threadIds?: string[]; // email only: the Message-IDs this email replies to
  attachments?: IncomingFile[]; // files the customer sent (saved by InboundService, see incoming-files.ts)
  ticketId?: string; // website widget: write into this ticket (the chat the visitor has open)
  newTicket?: boolean; // website widget: "New chat" → always a new ticket, even when another one is open
}

/** "Your message was delivered / read / failed" */
export interface StatusUpdate {
  externalId: string; // the provider's id of OUR message
  status: 'sent' | 'delivered' | 'read' | 'failed';
  error?: string;
}

/** "The customer read everything we sent up to this time" (TikTok says it this way, for the whole chat) */
export interface ReadUntil {
  sourceId: string; // the customer's id in that channel
  until: Date;
}

/** Everything a webhook body contained, grouped by the inbox it belongs to */
export interface ParsedWebhook {
  channelKey: string; // which inbox: WhatsApp phone_number_id, page id, bot id…
  messages: IncomingMessage[];
  statuses: StatusUpdate[];
  reads?: ReadUntil[];
}

/** An agent reply, ready to send */
export interface OutgoingMessage {
  to: string; // the customer's id in that channel (contact_identities.source_id)
  text: string;
  html?: string; // email: a formatted version (the satisfaction survey has stars you can click)
  subject?: string; // email
  inReplyTo?: string; // email
  references?: string[]; // email
  template?: { name: string; language: string; params: string[] }; // WhatsApp: an approved template instead of text
  attachments?: { name: string; contentType: string; url: string; storageKey: string }[]; // files the agent sends (url = a signed link)
}

/** What send() needs to know about the inbox */
export interface InboxConnection {
  inboxId: string;
  inboxName: string;
  channelKey: string;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
}

/** The result of connecting an inbox */
export interface Connected {
  channelKey: string;
  secrets: Record<string, string>; // saved encrypted
  config: Record<string, unknown>; // saved as normal (public) details
  webhookUrl?: string; // paste this in the provider's dashboard, if they don't take it automatically
  warning?: string;
  shownOnce?: Record<string, string>; // e.g. the API channel's api_key: shown to the admin now, never again
}

export interface ChannelAdapter {
  /** Check the keys with the provider and return what to save */
  connect(credentials: Record<string, string>, inboxId: string): Promise<Connected>;
  /** Provider webhook body → our simple format */
  parse(body: any): Promise<ParsedWebhook[]>;
  /** Our reply → provider. Returns the provider's id for the message. */
  send(inbox: InboxConnection, message: OutgoingMessage): Promise<{ externalId?: string }>;
  /** Some channels only allow replies for a while after the customer's last message */
  replyWindowHours?: number;
  /** The customer's real name and picture. Used when the webhook itself only has an id (Messenger, Instagram). */
  lookupProfile?(inbox: InboxConnection, sourceId: string): Promise<{ name?: string; avatarUrl?: string } | null>;
}
