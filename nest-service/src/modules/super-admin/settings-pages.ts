import { env } from '../../config/env';
// Super Admin → Settings: the same pages and keys as Chatwoot's Super Admin settings
// (chatwoot: app/controllers/super_admin/app_configs_controller.rb + app/helpers/super_admin/features.yml).
// Values are saved in platform_settings. Secrets are saved encrypted and never sent back.

export type SettingType = 'text' | 'secret' | 'boolean' | 'number';

export interface SettingField {
  key: string;
  label: string;
  type: SettingType;
}

export interface SettingsPage {
  id: string;
  name: string;
  group: string | null; // heading in the settings list (null = at the top)
  description: string;
  fields: SettingField[];
}

const text = (key: string, label: string): SettingField => ({ key, label, type: 'text' });
const secret = (key: string, label: string): SettingField => ({ key, label, type: 'secret' });
const toggle = (key: string, label: string): SettingField => ({ key, label, type: 'boolean' });
const number = (key: string, label: string): SettingField => ({ key, label, type: 'number' });

export const SETTINGS_PAGES: SettingsPage[] = [
  {
    id: 'general',
    name: 'General',
    group: null,
    description: 'Settings for the whole installation.',
    fields: [
      toggle('ENABLE_ACCOUNT_SIGNUP', 'Allow new accounts to sign up'),
      number('WEBHOOK_TIMEOUT', 'Webhook timeout (seconds)'),
      number('MAXIMUM_FILE_UPLOAD_SIZE', 'Maximum file upload size (MB)'),
      number('WIDGET_TOKEN_EXPIRY', 'Widget token expiry (days)'),
      text('FIREBASE_PROJECT_ID', 'Firebase project ID (push notifications)'),
      secret('FIREBASE_CREDENTIALS', 'Firebase credentials (JSON)'),
    ],
  },
  // ---------- Product ----------
  {
    id: 'custom_branding',
    name: 'Custom Branding',
    group: 'Product',
    description: 'Your own name, logo and links instead of Synexa Desk.',
    fields: [
      text('INSTALLATION_NAME', 'Installation name'),
      text('BRAND_NAME', 'Brand name'),
      text('LOGO', 'Logo URL'),
      text('LOGO_THUMBNAIL', 'Logo thumbnail URL'),
      text('BRAND_URL', 'Brand website'),
      text('WIDGET_BRAND_URL', 'Link in the chat widget'),
      text('TERMS_URL', 'Terms of service URL'),
      text('PRIVACY_URL', 'Privacy policy URL'),
    ],
  },
  {
    id: 'captain',
    name: 'Captain',
    group: 'Product',
    description: 'The AI models Captain uses.',
    fields: [
      secret('CAPTAIN_OPEN_AI_API_KEY', 'OpenAI API key'),
      text('CAPTAIN_OPEN_AI_MODEL', 'OpenAI model'),
      text('CAPTAIN_OPEN_AI_ENDPOINT', 'OpenAI endpoint'),
      secret('CAPTAIN_OPENROUTER_API_KEY', 'OpenRouter API key'),
      text('CAPTAIN_OPENROUTER_DECISION_MODEL_ENDPOINT', 'OpenRouter decision model endpoint'),
    ],
  },
  // ---------- Channels ----------
  {
    id: 'email',
    name: 'Email',
    group: 'Channels',
    description: 'Receiving forwarded emails.',
    fields: [text('MAILER_INBOUND_EMAIL_DOMAIN', 'Inbound email domain'), number('ACCOUNT_EMAILS_LIMIT', 'Emails per account per day')],
  },
  {
    id: 'facebook',
    name: 'Messenger',
    group: 'Channels',
    description: 'Your Meta app for Facebook Messenger.',
    fields: [
      text('FB_APP_ID', 'Facebook app ID'),
      text('FB_VERIFY_TOKEN', 'Webhook verify token'),
      secret('FB_APP_SECRET', 'Facebook app secret'),
      text('IG_VERIFY_TOKEN', 'Instagram verify token'),
      text('FACEBOOK_API_VERSION', 'Graph API version'),
      toggle('ENABLE_MESSENGER_CHANNEL_HUMAN_AGENT', 'Human agent tag (reply up to 7 days)'),
    ],
  },
  {
    id: 'instagram',
    name: 'Instagram',
    group: 'Channels',
    description: 'Your Meta app for Instagram DMs.',
    fields: [
      text('INSTAGRAM_APP_ID', 'Instagram app ID'),
      secret('INSTAGRAM_APP_SECRET', 'Instagram app secret'),
      text('INSTAGRAM_VERIFY_TOKEN', 'Webhook verify token'),
      text('INSTAGRAM_API_VERSION', 'API version'),
      toggle('ENABLE_INSTAGRAM_CHANNEL_HUMAN_AGENT', 'Human agent tag (reply up to 7 days)'),
    ],
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    group: 'Channels',
    description: `Your TikTok app for direct messages. In the TikTok developer portal add ${env.publicUrl}/oauth/tiktok/callback as the redirect URI (the webhook ${env.publicUrl}/webhooks/tiktok is set when an inbox signs in). API version: v1.3 if empty.`,
    fields: [text('TIKTOK_APP_ID', 'TikTok app ID'), secret('TIKTOK_APP_SECRET', 'TikTok app secret'), text('TIKTOK_API_VERSION', 'API version')],
  },
  // ---------- Authentication ----------
  {
    id: 'google',
    name: 'Google',
    group: 'Authentication',
    description: `"Sign in with Google" and Gmail inboxes. For Gmail inboxes, add ${env.publicUrl}/oauth/email/callback as a redirect URI in Google Cloud.`,
    fields: [
      text('GOOGLE_OAUTH_CLIENT_ID', 'OAuth client ID'),
      secret('GOOGLE_OAUTH_CLIENT_SECRET', 'OAuth client secret'),
      text('GOOGLE_OAUTH_REDIRECT_URI', 'Redirect URI'),
      toggle('ENABLE_GOOGLE_OAUTH_LOGIN', 'Allow "Sign in with Google"'),
    ],
  },
  {
    id: 'microsoft',
    name: 'Microsoft',
    group: 'Authentication',
    description: `Outlook / Microsoft 365 inboxes. Add ${env.publicUrl}/oauth/email/callback as a redirect URI in Azure.`,
    fields: [text('AZURE_APP_ID', 'Azure app ID'), secret('AZURE_APP_SECRET', 'Azure app secret')],
  },
  // ---------- Integrations ----------
  {
    id: 'stripe',
    name: 'Stripe',
    group: 'Integrations',
    description: 'Stripe app for billing information.',
    fields: [
      text('STRIPE_APP_AUTHORIZE_URL', 'Authorize URL'),
      secret('STRIPE_APP_SECRET_KEY', 'Secret key'),
      secret('STRIPE_APP_WEBHOOK_SECRET', 'Webhook secret'),
    ],
  },
  {
    id: 'linear',
    name: 'Linear',
    group: 'Integrations',
    description: 'Create Linear issues from tickets.',
    fields: [text('LINEAR_CLIENT_ID', 'Client ID'), secret('LINEAR_CLIENT_SECRET', 'Client secret')],
  },
  {
    id: 'notion',
    name: 'Notion',
    group: 'Integrations',
    description: 'Use Notion pages as knowledge.',
    fields: [text('NOTION_CLIENT_ID', 'Client ID'), secret('NOTION_CLIENT_SECRET', 'Client secret')],
  },
  {
    id: 'slack',
    name: 'Slack',
    group: 'Integrations',
    description: 'Reply to tickets from Slack.',
    fields: [text('SLACK_CLIENT_ID', 'Client ID'), secret('SLACK_CLIENT_SECRET', 'Client secret'), secret('SLACK_SIGNING_SECRET', 'Signing secret')],
  },
  {
    id: 'whatsapp_embedded',
    name: 'WhatsApp Embedded',
    group: 'Integrations',
    description: 'Meta embedded signup for WhatsApp.',
    fields: [
      text('WHATSAPP_APP_ID', 'App ID'),
      secret('WHATSAPP_APP_SECRET', 'App secret'),
      text('WHATSAPP_CONFIGURATION_ID', 'Configuration ID'),
      text('WHATSAPP_API_VERSION', 'API version'),
    ],
  },
  {
    id: 'shopify',
    name: 'Shopify',
    group: 'Integrations',
    description: 'The Synexa Desk Shopify app.',
    fields: [
      toggle('ENABLE_SHOPIFY_INTEGRATION', 'Turn on the Shopify integration'),
      text('SHOPIFY_CLIENT_ID', 'Client ID'),
      secret('SHOPIFY_CLIENT_SECRET', 'Client secret'),
      text('SHOPIFY_APP_STORE_URL', 'App Store URL'),
    ],
  },
];
