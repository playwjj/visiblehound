import type { Fetcher } from './fetcher.ts';

const ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';
const MARGIN_MS = 15 * 60_000;
export const CF_ROW_LIMIT = 5000;

export interface CfCaps { fields: Set<string>; maxAgeMs: number; maxDurationMs: number }
export interface CfRow { count: number; userAgent: string; path: string; status: number; verified: boolean; refererHost: string }

export class CloudflareError extends Error {}

const q = (s: string) => JSON.stringify(s);
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Reads Cloudflare's adaptive analytics. Counts are sampled and extrapolated, so low-volume
 * crawlers may be missing: zero rows does not mean zero visits.
 */
export class CloudflareAnalytics {
  constructor(private readonly fetcher: Fetcher, private readonly token: string, private readonly zoneId: string) {
    if (!/^[0-9a-f]{32}$/i.test(zoneId)) throw new CloudflareError('Zone ID must be 32 hexadecimal characters');
  }

  private async zone(selection: string): Promise<Record<string, unknown>> {
    const r = await this.fetcher.post(ENDPOINT, { query: `{viewer{zones(filter:{zoneTag:${q(this.zoneId)}}){${selection}}}}` }, { authorization: `Bearer ${this.token}` });
    let body: { data?: { viewer?: { zones?: Record<string, unknown>[] } }; errors?: { message?: string }[] | null };
    try {
      body = JSON.parse(r.text);
    } catch {
      throw new CloudflareError(`Cloudflare API: ${r.error ?? `HTTP ${r.status}`}`);
    }
    if (body.errors?.length) throw new CloudflareError(`Cloudflare API: ${body.errors.map((e) => e.message).join('; ').slice(0, 300)}`);
    if (r.status !== 200) throw new CloudflareError(`Cloudflare API: HTTP ${r.status}`);
    const zone = body.data?.viewer?.zones?.[0];
    // Must never be read as "zero traffic".
    if (!zone) throw new CloudflareError('Zone not visible to this token: check the zone ID and the Analytics: Read permission');
    return zone;
  }

  async capabilities(): Promise<CfCaps> {
    const z = await this.zone('settings{httpRequestsAdaptiveGroups{enabled availableFields notOlderThan maxDuration}}');
    const s = (z.settings as { httpRequestsAdaptiveGroups?: { enabled?: boolean; availableFields?: string[]; notOlderThan?: number; maxDuration?: number } })?.httpRequestsAdaptiveGroups;
    if (!s?.enabled) throw new CloudflareError('The HTTP requests dataset is not enabled for this zone');
    return {
      fields: new Set((s.availableFields ?? []).map((f) => f.replace(/^dimensions[_.]/, ''))),
      maxAgeMs: (s.notOlderThan ?? 86_400) * 1000, maxDurationMs: (s.maxDuration ?? 86_400) * 1000,
    };
  }

  /** Crawler requests in one window, busiest first. `truncated` is set when the row limit was reached. */
  async crawlers(from: Date, to: Date, tokens: string[], caps: CfCaps): Promise<{ rows: CfRow[]; truncated: boolean }> {
    const bot = caps.fields.has('verifiedBotCategory') ? ' verifiedBotCategory' : '';
    const any = tokens.map((t) => `{userAgent_like:${q(`%${t.replace(/[%_\\]/g, '')}%`)}}`).join(',');
    return this.groups(from, to, `OR:[${any}]`, `userAgent clientRequestPath edgeResponseStatus${bot}`);
  }

  /** Null when the plan does not expose the referring host (Free). */
  async referrals(from: Date, to: Date, hosts: string[], caps: CfCaps): Promise<{ rows: CfRow[]; truncated: boolean } | null> {
    if (!caps.fields.has('clientRefererHost')) return null;
    const any = hosts.map((h) => `{clientRefererHost_like:${q(`%${h}`)}}`).join(',');
    return this.groups(from, to, `edgeResponseStatus_lt:400,clientRequestHTTPMethodName:"GET",OR:[${any}]`, 'clientRefererHost clientRequestPath edgeResponseStatus');
  }

  private async groups(from: Date, to: Date, where: string, dimensions: string): Promise<{ rows: CfRow[]; truncated: boolean }> {
    const z = await this.zone(`httpRequestsAdaptiveGroups(limit:${CF_ROW_LIMIT},orderBy:[count_DESC],filter:{datetime_geq:${q(iso(from))},datetime_lt:${q(iso(to))},requestSource:"eyeball",${where}}){count dimensions{${dimensions}}}`);
    const rows = ((z.httpRequestsAdaptiveGroups ?? []) as { count: number; dimensions: Record<string, unknown> }[]).map((r) => ({
      count: Number(r.count), userAgent: String(r.dimensions.userAgent ?? ''), path: String(r.dimensions.clientRequestPath ?? '/'),
      status: Number(r.dimensions.edgeResponseStatus ?? 0), verified: !!r.dimensions.verifiedBotCategory, refererHost: String(r.dimensions.clientRefererHost ?? ''),
    }));
    return { rows, truncated: rows.length >= CF_ROW_LIMIT };
  }
}

/** UTC days that can still be read completely or up to now, oldest first. */
export function cfWindows(now: Date, days: number, caps: Pick<CfCaps, 'maxAgeMs' | 'maxDurationMs'>): { day: string; from: Date; to: Date; partial: boolean }[] {
  const out: { day: string; from: Date; to: Date; partial: boolean }[] = [];
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  // Cloudflare enforces the retention edge on whole hours.
  const oldest = Math.ceil((now.getTime() - caps.maxAgeMs + MARGIN_MS) / 3_600_000) * 3_600_000;
  for (let i = days - 1; i >= 0; i--) {
    const start = midnight - i * 86_400_000;
    const from = Math.max(start, oldest);
    const to = Math.min(start + 86_400_000, now.getTime());
    if (to - from < 60_000) continue;
    out.push({ day: new Date(start).toISOString().slice(0, 10), from: new Date(from), to: new Date(to), partial: from > start || to < start + 86_400_000 });
  }
  return out;
}
