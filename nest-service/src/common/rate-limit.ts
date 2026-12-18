// A tiny in-memory limiter: "at most `max` times per `seconds` for this key".
// Good enough for one server. With many servers, move this to Redis.
const hits = new Map<string, number[]>();

/** true when `key` already did more than `max` things in the last `seconds` */
export function tooMany(key: string, max: number, seconds: number): boolean {
  const now = Date.now();
  if (hits.size > 50_000) hits.clear(); // never grow forever
  const recent = (hits.get(key) ?? []).filter((time) => now - time < seconds * 1000);
  recent.push(now);
  hits.set(key, recent);
  return recent.length > max;
}
