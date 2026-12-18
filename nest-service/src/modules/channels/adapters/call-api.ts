import { BadRequestException } from '@nestjs/common';

/**
 * Calls a provider API and returns its JSON answer.
 * When the provider says no, throws an Error with the provider's own message (e.g. "Invalid OAuth access token").
 */
export async function callApi<T = any>(
  url: string,
  options: { method?: string; headers?: Record<string, string>; json?: unknown; form?: Record<string, string> } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.json);
  } else if (options.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(options.form).toString();
  }

  const response = await fetch(url, { method: options.method ?? (body ? 'POST' : 'GET'), headers, body, signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { message: text.slice(0, 200) };
  }
  if (!response.ok || data?.ok === false) {
    throw new Error(data?.error?.message ?? data?.description ?? data?.message ?? `The provider answered ${response.status}`);
  }
  return data as T;
}

/** Stops with a clear 400 when a required key is missing, e.g. need(credentials, ['access_token']) */
export function need(values: Record<string, string>, keys: string[]) {
  const missing = keys.filter((key) => !values?.[key]?.toString().trim());
  if (missing.length) throw new BadRequestException(`Missing: ${missing.join(', ')}`);
}
