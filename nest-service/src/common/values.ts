// Allowed values, the same lists as the CHECK rules in database/migrations/001_schema.sql

export const TICKET_STATUSES = ['new', 'open', 'pending', 'on_hold', 'solved', 'closed'] as const;
export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const TICKET_TYPES = ['question', 'problem', 'incident', 'task'] as const;
export const CHANNEL_TYPES = ['web', 'whatsapp', 'instagram', 'messenger', 'facebook', 'tiktok', 'email', 'shopify', 'sms', 'telegram', 'line', 'api'] as const;
export const ROLES = ['administrator', 'agent'] as const;
export const AVAILABILITY = ['online', 'busy', 'offline'] as const;

// Lowercase letters, numbers, _ and - (labels, short codes)
export const SLUG_PATTERN = /^[a-z0-9_-]+$/;

// An id as Postgres stores it (uuid): 8-4-4-4-12 hex characters
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
