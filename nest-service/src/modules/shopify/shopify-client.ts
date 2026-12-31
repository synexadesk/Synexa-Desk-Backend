import { BadGatewayException, BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { env } from '../../config/env';

export interface ShopifyConnection {
  shop: string; // abc.myshopify.com
  token: string; // the shop's access token (already decrypted)
  scopes?: string[]; // what the app was allowed to do when it was connected (set by ShopifyActionsService.connection)
}

const TIMEOUT_MS = 10_000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends one GraphQL request to the Shopify Admin API and returns its "data".
 *   - waits at most 10 seconds, and tries once more when Shopify does not answer or says "slow down"
 *   - when Shopify says no, throws with Shopify's own words
 */
export async function shopifyGraphql<T = any>(connection: ShopifyConnection, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const base = env.shopifyApiUrl || `https://${connection.shop}`;
  const url = `${base}/admin/api/${env.shopifyApiVersion}/graphql.json`;

  for (let attempt = 1; attempt <= 2; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-shopify-access-token': connection.token },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      if (attempt === 2) throw new BadGatewayException('Shopify is not answering, try again');
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      const text = await response.text().catch(() => '');
      if (/non-expiring/i.test(text)) throw new BadRequestException('Shopify no longer accepts this old kind of connection. Connect Shopify again (the new connection renews itself).');
      throw new BadRequestException('Shopify refused the connection. Connect Shopify again.');
    }
    if (response.status === 429 || response.status >= 500) {
      if (attempt === 2) throw new BadGatewayException('Shopify is busy, try again in a moment');
      await wait(1000);
      continue;
    }

    const body: any = await response.json().catch(() => ({}));
    const problem = body.errors?.[0];
    if (problem?.extensions?.code === 'THROTTLED' && attempt === 1) {
      await wait(1000);
      continue;
    }
    if (problem) throw new UnprocessableEntityException(problem.message ?? 'Shopify could not do this');
    return body.data as T;
  }
  throw new BadGatewayException('Shopify is not answering, try again');
}

/** Shopify answers "ok" with a list of problems (userErrors). One problem or more = it did not happen. */
export function throwUserErrors(errors: { message: string }[] | null | undefined) {
  if (errors?.length) throw new UnprocessableEntityException(errors.map((e) => e.message).join('. '));
}
