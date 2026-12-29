import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  BUILTIN, COMMUNITY_URL, Fetcher, fetchIpRanges, isStale, mergeCrawlers, parseCommunityList,
  type Brand, type CrawlerList, type IpRanges, type Lang,
} from '@visiblehound/core';
import { DB, type Db } from './db.ts';
import { policy } from './env.ts';

export interface Preferences { lang: Lang; brandName: string; brandLogo: string; retentionDays: number; autoUpdateLists: boolean }
const DEFAULTS: Preferences = { lang: 'zh', brandName: '', brandLogo: '', retentionDays: 400, autoUpdateLists: true };

@Injectable()
export class Settings {
  private readonly log = new Logger('Lists');
  constructor(@Inject(DB) private readonly db: Db) {}

  async get<T>(name: string): Promise<T | undefined> {
    const row = await this.db.selectFrom('settings').select('value').where('name', '=', name).executeTakeFirst();
    return row ? (JSON.parse(row.value) as T) : undefined;
  }
  async set(name: string, value: unknown): Promise<void> {
    const json = JSON.stringify(value);
    await this.db.insertInto('settings').values({ name, value: json }).onDuplicateKeyUpdate({ value: json }).execute();
  }

  async preferences(): Promise<Preferences> {
    return { ...DEFAULTS, ...(await this.get<Partial<Preferences>>('preferences')) };
  }
  async brand(): Promise<Brand> {
    const p = await this.preferences();
    return { name: p.brandName, logo: p.brandLogo };
  }

  async crawlers(): Promise<CrawlerList> {
    return mergeCrawlers(await this.get<CrawlerList>('community_crawlers'));
  }
  ipRanges(): Promise<IpRanges | undefined> {
    return this.get<IpRanges>('ip_ranges');
  }

  async lists() {
    const [list, ranges] = await Promise.all([this.crawlers(), this.ipRanges()]);
    return { crawlers: { version: list.version, source: list.source, count: list.crawlers.length, stale: isStale(list), builtin: BUILTIN.version }, ipRanges: { fetchedAt: ranges?.fetchedAt ?? null, lists: Object.keys(ranges?.lists ?? {}).length } };
  }

  /** Downloads public lists only; nothing about this instance is sent. */
  async refreshLists(): Promise<string[]> {
    const fetcher = new Fetcher(policy);
    const errors: string[] = [];
    try {
      const r = await fetcher.get(COMMUNITY_URL);
      try {
        if (r.status !== 200) throw new Error(r.error ?? `HTTP ${r.status}`);
        await this.set('community_crawlers', parseCommunityList(JSON.parse(r.text), new Date().toISOString().slice(0, 10)));
      } catch (e) {
        errors.push(`${COMMUNITY_URL}: ${(e as Error).message}`);
      }
      const ip = await fetchIpRanges(fetcher, await this.ipRanges());
      if (Object.keys(ip.ranges.lists).length) await this.set('ip_ranges', ip.ranges);
      errors.push(...ip.errors);
    } finally {
      fetcher.close();
    }
    for (const e of errors) this.log.warn(e);
    await this.set('lists_checked_at', new Date().toISOString());
    return errors;
  }

  async refreshListsIfDue(): Promise<void> {
    if (!(await this.preferences()).autoUpdateLists) return;
    const last = await this.get<string>('lists_checked_at');
    if (!last || Date.now() - Date.parse(last) > 86_400_000) await this.refreshLists();
  }
}
