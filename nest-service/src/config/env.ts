import 'dotenv/config';

// All settings in one place, read from the .env file (see .env.example)
function read(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`Missing setting ${name} in .env`);
  return value;
}

export const env = {
  port: Number(read('PORT', '4000')),
  jwtSecret: read('JWT_SECRET'),
  accessTokenMinutes: Number(read('ACCESS_TOKEN_MINUTES', '15')),
  refreshTokenDays: Number(read('REFRESH_TOKEN_DAYS', '30')),
  corsOrigin: read('CORS_ORIGIN', 'http://localhost:3000'),
  aiServiceUrl: read('AI_SERVICE_URL', '').replace(/\/$/, ''),
  serviceToken: read('SERVICE_TOKEN', ''),
  captainMonthlyTokenBudget: Number(read('CAPTAIN_MONTHLY_TOKEN_BUDGET', '500000')),
  // v1 = the old AI flow, v2 = the new flow (plan of Dec 2026: guard + understand LLM calls, two lanes, policy check, QA)
  captainPipeline: read('CAPTAIN_PIPELINE', 'v1').trim().toLowerCase(),
  // v2: how long to wait for more messages from the same customer before the AI answers them all at once
  captainWaitMs: Number(read('CAPTAIN_WAIT_MS', '2500')),

  // ---- Channels (Settings → Inboxes) ----
  // The address providers call for webhooks. On a laptop use a tunnel (ngrok / Cloudflare Tunnel).
  publicUrl: read('PUBLIC_URL', 'http://localhost:4000').replace(/\/$/, ''),
  // Encrypts channel keys and email passwords before they are saved (32 random bytes, base64)
  secretsKey: read('SECRETS_KEY'),
  // Meta app (WhatsApp, Instagram, Messenger)
  metaAppSecret: read('META_APP_SECRET', ''),
  metaVerifyToken: read('META_VERIFY_TOKEN', ''),
  metaGraphUrl: read('META_GRAPH_URL', 'https://graph.facebook.com/v23.0'),
  telegramApiUrl: read('TELEGRAM_API_URL', 'https://api.telegram.org'),
  twilioApiUrl: read('TWILIO_API_URL', 'https://api.twilio.com'),
  lineApiUrl: read('LINE_API_URL', 'https://api.line.me'),
  // Gmail / Outlook sign-in for email inboxes (only changed in tests)
  googleAuthUrl: read('GOOGLE_AUTH_URL', 'https://accounts.google.com/o/oauth2/v2/auth'),
  googleTokenUrl: read('GOOGLE_TOKEN_URL', 'https://oauth2.googleapis.com/token'),
  microsoftLoginUrl: read('MICROSOFT_LOGIN_URL', 'https://login.microsoftonline.com/common/oauth2/v2.0'),
  // TikTok Business Messaging (only changed in tests; the API version is in Super Admin → Settings → TikTok)
  tiktokAuthUrl: read('TIKTOK_AUTH_URL', 'https://www.tiktok.com/v2/auth/authorize/'),
  tiktokApiUrl: read('TIKTOK_API_URL', 'https://business-api.tiktok.com/open_api'),
  uploadDir: read('UPLOAD_DIR', 'uploads'), // attachments are saved here (see common/file-storage.ts)
  // Supabase Storage for attachments: when BOTH are set, files go to a private bucket instead of the disk
  supabaseUrl: read('SUPABASE_URL', '').replace(/\/$/, ''), // https://<project>.supabase.co
  supabaseServiceKey: read('SUPABASE_SERVICE_ROLE_KEY', ''),
  supabaseBucket: read('SUPABASE_STORAGE_BUCKET', 'omnidesk-files'),
  // Email: forwarded emails arrive at /webhooks/email with this secret; addresses look like support-xxxx@<domain>
  emailInboundSecret: read('EMAIL_INBOUND_SECRET', ''),
  emailInboundDomain: read('EMAIL_INBOUND_DOMAIN', 'inbound.omnidesk.local'),
  emailPollSeconds: Number(read('EMAIL_POLL_SECONDS', '60')), // 0 = don't read IMAP mailboxes
  timerSeconds: Number(read('TIMER_SECONDS', '60')), // SLA misses + auto-resolve; 0 = off
  // Shopify app
  shopifyApiKey: read('SHOPIFY_API_KEY', ''),
  shopifyApiSecret: read('SHOPIFY_API_SECRET', ''),
  // What the app may do in the shop. write_orders / draft orders are for the order actions (cancel, refund, address, duplicate, create).
  shopifyScopes: read('SHOPIFY_SCOPES', 'read_orders,write_orders,read_customers,read_products,read_draft_orders,write_draft_orders,write_order_edits,write_returns,write_merchant_managed_fulfillment_orders,write_customers,write_discounts,write_store_credit_account_transactions,read_locations'),
  shopifyApiVersion: read('SHOPIFY_API_VERSION', '2026-10'),
  shopifyApiUrl: read('SHOPIFY_API_URL', '').replace(/\/$/, ''), // tests point this to a pretend Shopify; empty = https://<shop>

  // ---- System emails (invites, password reset, CSAT) sent over SMTP ----
  // Without SMTP_HOST the emails are only written to the log (fine on a laptop).
  smtpHost: read('SMTP_HOST', ''),
  smtpPort: Number(read('SMTP_PORT', '587')),
  smtpSecure: read('SMTP_SECURE', 'false') === 'true', // true = port 465 (SSL); false = 587 (STARTTLS)
  smtpUser: read('SMTP_USER', ''),
  smtpPassword: read('SMTP_PASSWORD', ''),
  mailFrom: read('MAIL_FROM', 'Synexa Desk <no-reply@omnidesk.local>'),
  inviteViaStoreSmtp: read('INVITE_VIA_STORE_SMTP', 'true') === 'true', // invites go out through the store's own email inbox when it has SMTP (the tests turn this off)
  // The frontend's address, for the links in emails
  appUrl: read('APP_URL', 'http://localhost:3000').replace(/\/$/, ''),

  // Settings → Integrations → Webhooks: only https:// addresses on the public internet.
  // true = also http:// and this computer's own addresses (only while developing / testing).
  allowPrivateWebhookUrls: read('ALLOW_PRIVATE_WEBHOOK_URLS', 'false') === 'true',
};

if (Buffer.from(env.secretsKey, 'base64').length !== 32) {
  throw new Error('SECRETS_KEY must be 32 random bytes in base64. Make one with:  openssl rand -base64 32');
}
