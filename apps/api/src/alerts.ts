import { Inject, Injectable, Logger } from '@nestjs/common';
import { Fetcher, type AuditReport, type L, type Lang } from '@visiblehound/core';
import type { Selectable } from 'kysely';
import nodemailer from 'nodemailer';
import type { SitesTable } from './db.ts';
import { env, policy } from './env.ts';
import { unseal } from './secrets.ts';
import { Settings } from './settings.ts';

export type Site = Selectable<SitesTable>;

/** What changed for the worse (or recovered) since the previous audit. Empty means nothing to say. */
export function compareReports(before: AuditReport, after: AuditReport, drop: number, lang: Lang): string[] {
  const zh = lang === 'zh';
  const out: string[] = [];
  if (before.target !== after.target) return [];
  const had = new Set(before.vetoes.map((v) => v.id));
  const has = new Set(after.vetoes.map((v) => v.id));
  for (const v of after.vetoes) if (!had.has(v.id)) out.push(`${zh ? '新红标' : 'New red flag'}: ${v.message[lang]}`);
  for (const v of before.vetoes) if (!has.has(v.id)) out.push(`${zh ? '红标已消除' : 'Red flag cleared'}: ${v.message[lang]}`);
  // Scores from different tiers or tool versions are not comparable.
  const comparable = before.contentTier === after.contentTier && before.tool.version === after.tool.version;
  if (before.total !== null && after.total === null) out.push(zh ? `无法评分（上次 ${before.total}）：页面正文没有读到` : `Not scored (was ${before.total}): page content could not be read`);
  else if (comparable && before.total !== null && after.total !== null && before.total - after.total >= drop) out.push(zh ? `总分从 ${before.total} 降到 ${after.total}` : `Score fell from ${before.total} to ${after.total}`);
  for (const c of after.checks) {
    const old = before.checks.find((x) => x.id === c.id);
    if (c.weight && c.status === 'fail' && old && old.status !== 'fail' && old.status !== 'unknown') out.push(`${zh ? '检查项变为未通过' : 'Check now failing'}: ${c.title[lang]} (${c.summary[lang]})`);
  }
  return out;
}

@Injectable()
export class Alerts {
  private readonly log = new Logger('Alerts');
  constructor(@Inject(Settings) private readonly settings: Settings) {}

  /** Returns delivery errors; an alert that cannot be sent must not fail the audit. */
  async send(site: Site, changes: string[], path: string, about?: L): Promise<string[]> {
    const { lang } = await this.settings.preferences();
    const url = `${env.appUrl}${path}`;
    const subject = about ? about[lang] : lang === 'zh' ? `${site.name} 的 AI 可读性有变化` : `AI readability changed for ${site.name}`;
    const text = [subject, ...changes.map((c) => `- ${c}`), url].join('\n');
    const errors: string[] = [];
    const webhook = unseal(site.webhook_sealed, `webhook:${site.id}`);
    if (site.webhook_sealed && !webhook) errors.push('Webhook: stored with another SECRET_KEY, enter it again');
    if (webhook) {
      const fetcher = new Fetcher(policy);
      const r = await fetcher.post(webhook, { text, site: site.name, target: site.url, changes, url });
      fetcher.close();
      if (r.status < 200 || r.status >= 300) errors.push(`Webhook: ${r.error ?? `HTTP ${r.status}`}`);
    }
    if (site.alert_email) {
      try {
        if (!env.smtpUrl || !env.mailFrom) throw new Error('SMTP_URL and MAIL_FROM are not set');
        await nodemailer.createTransport(env.smtpUrl).sendMail({ from: env.mailFrom, to: site.alert_email, subject, text });
      } catch (e) {
        errors.push(`Email: ${(e as Error).message}`);
      }
    }
    for (const e of errors) this.log.warn(`${site.name}: ${e}`);
    return errors;
  }
}
