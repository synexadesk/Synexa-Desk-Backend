import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { cleanUp, PASSWORD, startApp, TEST_AGENT } from './helpers';

describe('Login and sessions', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await startApp();
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('GET /health works without logging in', async () => {
    const res = await http().get('/health').expect(200);
    expect(res.body.database).toBe('ok');
  });

  it('rejects a wrong password', () => http().post('/auth/login').send({ email: 'alex@abcfashion.pk', password: 'wrong-password' }).expect(401));

  it('rejects an invited person who has not set a password yet', () =>
    http().post('/auth/login').send({ email: 'hira@abcfashion.pk', password: PASSWORD }).expect(401));

  it('rejects a bad email before touching the database', () => http().post('/auth/login').send({ email: 'not-an-email', password: 'x' }).expect(400));

  it('needs a token for everything else', () => http().get('/tickets').expect(401));

  it('login → me → refresh → logout', async () => {
    const res = await http().post('/auth/login').set('user-agent', TEST_AGENT).send({ email: 'alex@abcfashion.pk', password: PASSWORD }).expect(200);
    const { access_token, refresh_token, user, stores } = res.body;
    expect(user.email).toBe('alex@abcfashion.pk');
    expect(user.password_hash).toBeUndefined(); // secrets never leave the server
    expect(stores.map((s: { tenant_name: string }) => s.tenant_name)).toEqual(['ABC Fashion', 'Acme Retail']);

    await http().get('/auth/me').set('authorization', `Bearer ${access_token}`).expect(200);

    // Refresh gives new tokens, and the old refresh token stops working
    const fresh = await http().post('/auth/refresh').send({ refresh_token }).expect(200);
    expect(fresh.body.refresh_token).not.toBe(refresh_token);
    await http().post('/auth/refresh').send({ refresh_token }).expect(401);

    // After logout the session is closed for every token of it
    await http().post('/auth/logout').set('authorization', `Bearer ${fresh.body.access_token}`).expect(200);
    await http().get('/auth/me').set('authorization', `Bearer ${fresh.body.access_token}`).expect(401);
  });
});
