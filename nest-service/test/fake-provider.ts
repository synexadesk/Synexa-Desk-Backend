import http from 'node:http';

export const FAKE_PROVIDER_PORT = 4599;
export const FAKE_PROVIDER_URL = `http://127.0.0.1:${FAKE_PROVIDER_PORT}`;

export interface FakeCall {
  method: string;
  path: string;
  body: any;
  headers: http.IncomingHttpHeaders;
}

/**
 * A pretend Meta (WhatsApp / Instagram / Messenger), Telegram and Twilio API for the tests.
 * It remembers every call and answers like the real APIs do. "bad-token" is always refused.
 */
export async function startFakeProvider() {
  const calls: FakeCall[] = [];
  let counter = 0;

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const isJson = (req.headers['content-type'] ?? '').includes('json');
      const body = isJson ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
      const path = (req.url ?? '').split('?')[0];
      calls.push({ method: req.method ?? 'GET', path, body, headers: req.headers });
      counter++;
      const answer = (status: number, data: object) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };

      // A customer's photo on WhatsApp: first Meta gives its download link, then the bytes
      if (path.startsWith('/graph/e2e-media-')) return answer(200, { url: `${FAKE_PROVIDER_URL}/media/${path.split('/').pop()}`, mime_type: 'image/jpeg' });
      if (path.startsWith('/media/')) {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        return res.end(`E2E-IMAGE-BYTES-${path.split('/').pop()}`);
      }
      // Meta Graph API
      if (path.startsWith('/graph/')) {
        if (req.headers.authorization === 'Bearer bad-token') return answer(401, { error: { message: 'Invalid OAuth access token' } });
        if (path === '/graph/me/messages') return answer(200, { recipient_id: body.recipient?.id, message_id: `m_e2e_${counter}` });
        if (path.endsWith('/messages')) return answer(200, { messages: [{ id: `wamid.e2e.out${counter}` }] });
        if (path.endsWith('/subscribed_apps')) return answer(200, { success: true });
        // Comments under posts: a public reply gets an id (Instagram: /replies, Facebook: /comments)
        if (req.method === 'POST' && (path.endsWith('/replies') || path.endsWith('/comments'))) return answer(200, { id: `reply_e2e_${counter}` });
        // WhatsApp message templates: new ones wait for review; the list has one approved and one rejected
        if (path.endsWith('/message_templates')) {
          if (req.method === 'POST') return answer(200, { id: `tpl_e2e_${counter}`, status: 'PENDING', category: body.category });
          if (req.method === 'DELETE') return answer(200, { success: true });
          return answer(200, {
            data: [
              { id: 'tpl_e2e_shipped', name: 'e2e_order_shipped', status: 'APPROVED', category: 'UTILITY', language: 'en', components: [{ type: 'BODY', text: 'Hi {{1}}, your order {{2}} has shipped' }] },
              { id: 'tpl_e2e_sale', name: 'e2e_big_sale', status: 'REJECTED', category: 'MARKETING', language: 'en', rejected_reason: 'PROMOTIONAL', components: [{ type: 'BODY', text: 'Sale!' }] },
            ],
          });
        }
        return answer(200, { display_phone_number: '+92 300 0000000', verified_name: 'E2E Shop', name: 'E2E Page', username: 'e2e_shop' });
      }
      // A store's own server getting OmniDesk webhooks ("down" answers 500)
      if (path.startsWith('/my-server/')) return path.endsWith('/down') ? answer(500, { error: 'down' }) : answer(200, { ok: true });
      // Google / Microsoft sign-in (email inboxes): a code → tokens; a refresh token → a new access token
      if (path === '/google/token' || path === '/microsoft/token') {
        const who = path.startsWith('/google') ? 'google' : 'microsoft';
        if (body.client_secret !== 'e2e-client-secret') return answer(401, { error: 'invalid_client', error_description: 'The client secret is wrong' });
        if (body.grant_type === 'authorization_code') {
          if (body.code !== 'e2e-good-code') return answer(400, { error: 'invalid_grant', error_description: 'The code has expired' });
          // Google puts the address in "email", Microsoft in "preferred_username"
          const claims = who === 'google' ? { email: 'E2E-Shop@gmail.com' } : { preferred_username: 'e2e-shop@outlook.com' };
          const idToken = `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
          return answer(200, { access_token: `${who}-access-1`, refresh_token: `${who}-refresh-1`, expires_in: 3600, id_token: idToken });
        }
        if (!String(body.refresh_token).startsWith(`${who}-refresh-`)) return answer(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        // Microsoft hands out a new refresh token each time
        return answer(200, { access_token: `${who}-access-2`, expires_in: 3600, ...(who === 'microsoft' ? { refresh_token: 'microsoft-refresh-2' } : {}) });
      }
      // TikTok Business Messaging API ({ code: 0, data } = OK)
      if (path.startsWith('/tiktok/v1.3/')) {
        const api = path.slice('/tiktok/v1.3'.length);
        const ok = (data: object = {}) => answer(200, { code: 0, message: 'OK', data });
        const refused = (message: string) => answer(200, { code: 40001, message });
        if (api === '/tt_user/oauth2/token/') {
          if (body.client_secret !== 'e2e-tiktok-secret') return refused('Invalid client secret');
          if (body.auth_code !== 'e2e-tiktok-code' && body.auth_code !== 'e2e-tiktok-code-few-scopes') return refused('Invalid auth code');
          const scope = body.auth_code === 'e2e-tiktok-code' ? 'user.info.basic,user.info.username,user.info.profile,message.list.read,message.list.send,message.list.manage' : 'user.info.basic';
          return ok({ open_id: 'e2e-tt-business', scope, access_token: 'tt-access-1', refresh_token: 'tt-refresh-1', expires_in: 86400, refresh_token_expires_in: 31536000 });
        }
        if (api === '/tt_user/oauth2/refresh_token/') {
          if (body.refresh_token !== 'tt-refresh-1') return refused('Invalid refresh token');
          return ok({ access_token: 'tt-access-2', refresh_token: 'tt-refresh-2', expires_in: 86400, refresh_token_expires_in: 31536000 });
        }
        if (api === '/business/webhook/update/') return ok({ callback_url: body.callback_url });
        if (req.headers['access-token'] !== 'tt-access-1' && req.headers['access-token'] !== 'tt-access-2') return refused('Access token is invalid');
        if (api === '/business/get/') return ok({ username: 'e2e_shop', display_name: 'E2E TikTok Shop' });
        if (api === '/business/message/send/') return ok({ message: { message_id: `tt_out_${counter}` } });
        if (api === '/business/message/media/upload/') return ok({ media_id: `tt_media_${counter}` });
        if (api === '/business/message/media/download/') return ok({ download_url: `${FAKE_PROVIDER_URL}/tiktok-file/${body.media_id}` });
      }
      if (path.startsWith('/tiktok-file/')) {
        if (!req.headers['x-user']) return answer(403, { message: 'No x-user' });
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        return res.end(`E2E-TIKTOK-PICTURE-${path.split('/').pop()}`);
      }
      // LINE Messaging API
      if (path.startsWith('/line/')) {
        if (req.headers.authorization === 'Bearer bad-token') return answer(401, { message: 'Authentication failed' });
        if (path === '/line/v2/bot/info') return answer(200, { userId: 'Ue2e0000000000000000000000000line', basicId: '@e2eshop', displayName: 'E2E LINE Shop' });
        if (path === '/line/v2/bot/message/push') return answer(200, { sentMessages: [{ id: `line_e2e_${counter}` }] });
      }
      // A customer's own app (API channel): it receives our replies here
      if (path === '/my-app/hook') return answer(200, { id: `app_msg_${counter}` });
      // Store's own Captain tools (https://… routed here in internal-ai.e2e-spec.ts)
      if (path === '/captain-tool/parcel') {
        if (req.headers.authorization !== 'Bearer e2e-tool-secret') return answer(401, { error: 'Unauthorized' });
        return answer(200, { tracking: 'In transit', code: body.code });
      }
      if (path === '/captain-tool/long') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('X'.repeat(2500));
      }
      // Telegram Bot API
      if (path.startsWith('/telegram/')) {
        if (path.includes('bad-token')) return answer(401, { ok: false, description: 'Unauthorized' });
        if (path.endsWith('/getMe')) return answer(200, { ok: true, result: { id: 777000111, username: 'e2e_bot' } });
        if (path.endsWith('/setWebhook')) return answer(200, { ok: true, result: true });
        if (path.endsWith('/sendMessage')) return answer(200, { ok: true, result: { message_id: 500 + counter } });
      }
      // Twilio
      if (path.startsWith('/twilio/')) {
        if (path.endsWith('/Messages.json')) return answer(201, { sid: `SM_e2e_out${counter}` });
        return answer(200, { sid: 'AC_e2e', status: 'active' });
      }
      answer(404, { message: 'unknown fake route' });
    });
  });

  await new Promise<void>((resolve) => server.listen(FAKE_PROVIDER_PORT, '127.0.0.1', resolve));
  return {
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
