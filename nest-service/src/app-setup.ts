import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'node:path';
import { env } from './config/env';

/**
 * Settings shared by the real server (main.ts) and the tests.
 * (The app must also be created with { rawBody: true }, so webhook signatures can be checked.)
 */
export function setUpApp(app: NestExpressApplication) {
  // Our frontend may call every route. The chat widget runs on shop websites, so /widget routes allow any website.
  app.enableCors((req, callback) => {
    const isWidget = (req.url ?? '').startsWith('/widget');
    callback(null, isWidget ? { origin: true } : { origin: env.corsOrigin, credentials: true });
  });

  // Forwarded emails can be large
  app.useBodyParser('json', { limit: '10mb' });

  // public/widget.js and public/widget-demo.html
  app.useStaticAssets(join(process.cwd(), 'public'));
}
