// Runs before every test file (see jest-e2e.json → setupFiles).
// Points the providers (Meta, Telegram, Twilio) to a pretend server on this laptop, and sets test secrets.
// These win over .env, because dotenv never overwrites a value that is already set.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_PROVIDER_URL } from './fake-provider';

Object.assign(process.env, {
  PUBLIC_URL: 'https://e2e.omnidesk.test',
  META_GRAPH_URL: `${FAKE_PROVIDER_URL}/graph`,
  LINE_API_URL: `${FAKE_PROVIDER_URL}/line`,
  GOOGLE_AUTH_URL: `${FAKE_PROVIDER_URL}/google/auth`,
  GOOGLE_TOKEN_URL: `${FAKE_PROVIDER_URL}/google/token`,
  MICROSOFT_LOGIN_URL: `${FAKE_PROVIDER_URL}/microsoft`,
  TIKTOK_AUTH_URL: `${FAKE_PROVIDER_URL}/tiktok-auth`,
  TIKTOK_API_URL: `${FAKE_PROVIDER_URL}/tiktok`,
  ALLOW_PRIVATE_WEBHOOK_URLS: 'true', // the webhook tests call the fake server on 127.0.0.1
  TELEGRAM_API_URL: `${FAKE_PROVIDER_URL}/telegram`,
  TWILIO_API_URL: `${FAKE_PROVIDER_URL}/twilio`,
  META_APP_SECRET: 'e2e-meta-secret',
  META_VERIFY_TOKEN: 'e2e-verify',
  EMAIL_INBOUND_SECRET: 'e2e-email-secret',
  EMAIL_INBOUND_DOMAIN: 'inbound.omnidesk.local',
  EMAIL_POLL_SECONDS: '0',
  TIMER_SECONDS: '0', // the tests run the timers' jobs themselves
  UPLOAD_DIR: join(tmpdir(), 'omnidesk-e2e-uploads'), // test files never land in the project
  SHOPIFY_API_KEY: 'e2e-shopify-key',
  SHOPIFY_API_SECRET: 'e2e-shopify-secret',
  SERVICE_TOKEN: 'e2e-service-token',
  CAPTAIN_PIPELINE: 'v1', // the old AI flow, whatever the local .env says (the v2 flow has its own tests in the AI service)
  INVITE_VIA_STORE_SMTP: 'false', // the dev database has a real store inbox: tests must never send a real email through it
});
