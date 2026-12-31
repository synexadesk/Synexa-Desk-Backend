import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { setUpApp } from './app-setup';
import { env } from './config/env';

// A server must keep running: an unexpected error (e.g. the database not reachable for a moment)
// is written to the log instead of stopping the whole API.
process.on('unhandledRejection', (error) => console.error('Unexpected error (the API keeps running):', error));

async function start() {
  // rawBody: webhooks are signed over the exact bytes the provider sent
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  setUpApp(app);
  await app.listen(env.port);
  console.log(`Synexa Desk API is running on http://localhost:${env.port}`);
  console.log(`Widget demo: http://localhost:${env.port}/widget-demo.html`);
}

start();
