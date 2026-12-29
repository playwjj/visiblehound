import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { styleText } from 'node:util';
import {
  actions, audit, COMMUNITY_URL, createDeepJudge, Fetcher, fetchRobots, isStale, llmsDraft, mergeCrawlers, normalizeTarget,
  parseCommunityList, renderHtml, renderMarkdown, robotsSnippet, validateWeights, VERSION,
  type AuditOptions, type AuditReport, type CrawlerList, type CrawlerOverride, type FetchPolicy, type L, type Lang, type RobotsChoice,
} from '@visiblehound/core';
import { Command, InvalidArgumentError, Option } from 'commander';
import { findChrome, htmlToPdf } from './pdf.ts';

const EXIT_GATE = 1;
const EXIT_ERROR = 2;
const FORMATS = ['html', 'pdf', 'json', 'md'];
const configDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'visiblehound');
const communityFile = join(configDir, 'community-crawlers.json');
const overrideFile = join(configDir, 'crawlers.json');

const env = process.env;
const defaultLang: Lang = /^zh/i.test(env.LC_ALL || env.LC_MESSAGES || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale) ? 'zh' : 'en';
const log = (s = '') => process.stdout.write(`${s}\n`);
const warn = (s: string) => process.stderr.write(`${s}\n`);
const paint = (style: Parameters<typeof styleText>[0], s: string) => styleText(style, s, { stream: process.stdout });

const integer = (min: number, max: number) => (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new InvalidArgumentError(`Expected a whole number from ${min} to ${max}.`);
  return n;
};
const csv = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);
const langOption = () => new Option('--lang <lang>', 'output language').choices(['zh', 'en']).default(defaultLang);
const privateOption = () => new Option('--allow-private', 'allow localhost and private addresses (for your own dev server)');

async function readJson<T>(file: string, optional = false): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (e) {
    if (optional && (e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`Cannot read ${file}: ${(e as Error).message}`);
  }
}

async function loadCrawlers(file?: string): Promise<CrawlerList> {
  const community = await readJson<CrawlerList>(communityFile, true);
  return mergeCrawlers(community, await readJson<CrawlerOverride>(file ?? overrideFile, !file));
}

/** The CLI runs on the user's machine, where proxies answer DNS from 198.18.0.0/15; servers must not allow that. */
const policyOf = (o: { allowPrivate?: boolean }): FetchPolicy => ({ allowFakeIp: true, allowPrivate: !!o.allowPrivate });

function printSummary(r: AuditReport, lang: Lang): void {
  const zh = lang === 'zh';
  const color = { pass: 'green', warn: 'yellow', fail: 'red', info: 'cyan', unknown: 'gray' } as const;
  const mark = { pass: '✓', warn: '!', fail: '✗', info: 'i', unknown: '?' };
  log();
  log(`${paint('bold', new URL(r.finalUrl).host)}  ${paint('bold', r.total === null ? (zh ? '无法评分' : 'not scored') : `${r.total}/100`)}  ${paint('gray', (['A', 'B', 'C'] as const).map((g) => `${g} ${r.groups[g].score ?? '?'}/${r.groups[g].max}`).join('  '))}`);
  log(paint('gray', zh ? '可读性分 = 准备程度，不是引用率' : 'Readiness score, not a citation rate'));
  for (const v of r.vetoes) log(paint('red', `■ [${v.confidence === 'confirmed' ? (zh ? '确定' : 'confirmed') : zh ? '疑似' : 'suspected'}] ${v.message[lang]}`));
  log();
  for (const c of r.checks) log(`${paint(color[c.status], mark[c.status])} ${c.group} ${c.title[lang]}: ${c.summary[lang]}`);
  const todo = actions(r);
  if (todo.length) {
    log(`\n${paint('bold', zh ? '修复清单（按证据强度排序）' : 'Fix list (strongest evidence first)')}`);
    todo.forEach((c, i) => log(`${i + 1}. ${c.fix![lang]}`));
  }
  log(paint('gray', `\n${zh ? '爬虫名单' : 'Crawler list'}: ${r.crawlerList.source}`));
  for (const n of r.notes) log(paint('gray', n[lang]));
}

interface AuditFlags {
  pages: number; format?: string[]; out?: string; json?: boolean; lang: Lang; compare: string[]; minScore?: number; failOnFlag?: boolean;
  deep?: boolean; deepPages: number; model?: string; crawlers?: string; weights?: string; probe: boolean; ignoreRobots?: boolean; allowPrivate?: boolean;
}

async function runAudit(domain: string, o: AuditFlags): Promise<void> {
  const bad = o.format?.find((f) => !FORMATS.includes(f));
  if (bad) throw new Error(`Unknown format: ${bad} (use ${FORMATS.join(', ')})`);
  const targets = [domain, ...o.compare];
  targets.forEach(normalizeTarget);
  const base: AuditOptions = {
    maxPages: o.pages, crawlers: await loadCrawlers(o.crawlers), policy: policyOf(o), probe: o.probe,
    ...(o.weights && { weights: validateWeights((await readJson<Record<string, unknown>>(o.weights))!) }),
    ...(o.deep && { deep: { judge: createDeepJudge({ ...(o.model && { model: o.model }) }), pages: o.deepPages } }),
  };
  const outcomes = await Promise.allSettled(targets.map((t, i) => audit(t, {
    ...base,
    ignoreRobots: i === 0 && !!o.ignoreRobots, // never for competitors
    onProgress: (m: L) => warn(paintErr(`${t}: ${m[o.lang]}…`)),
  })));
  const first = outcomes[0]!;
  if (first.status === 'rejected') throw new Error(`${domain}: ${(first.reason as Error).message}`);
  const reports: AuditReport[] = [];
  outcomes.forEach((r, i) => (r.status === 'fulfilled' ? reports.push(r.value) : warn(`${targets[i]}: ${(r.reason as Error).message}`)));

  if (o.json) log(JSON.stringify(reports.length > 1 ? reports : reports[0], null, 2));
  else reports.forEach((r) => printSummary(r, o.lang));

  const stem = o.out ?? `visiblehound-report-${new URL(reports[0]!.finalUrl).host.replace(/[^\w.-]/g, '_')}`;
  if (o.format) await mkdir(dirname(stem), { recursive: true });
  for (const f of o.format ?? []) {
    const file = `${stem}.${f}`;
    if (f === 'pdf') {
      const chrome = await findChrome();
      if (!chrome) throw new Error('PDF needs Chrome, Chromium or Edge. Install one, set CHROME_PATH, or use --format html.');
      await htmlToPdf(renderHtml(reports, o.lang), file, chrome);
    } else {
      await writeFile(file, f === 'html' ? renderHtml(reports, o.lang) : f === 'md' ? renderMarkdown(reports, o.lang) : `${JSON.stringify(reports, null, 2)}\n`);
    }
    warn(`→ ${file}`);
  }

  const mine = reports[0]!;
  if (o.minScore !== undefined && (mine.total === null || mine.total < o.minScore)) {
    warn(`Gate failed: score ${mine.total ?? 'unavailable'} < ${o.minScore}`);
    process.exitCode = EXIT_GATE;
  }
  const flags = mine.vetoes.filter((v) => v.confidence === 'confirmed');
  if (o.failOnFlag && flags.length) {
    warn(`Gate failed: ${flags.map((v) => v.id).join(', ')}`);
    process.exitCode = EXIT_GATE;
  }
  // Rule-based scores are not comparable with deep ones, so a silent downgrade must not pass a gate.
  const downgraded = o.deep ? reports.filter((r) => r.contentTier !== 'deep') : [];
  for (const r of downgraded) warn(`--deep gave no result for ${r.finalUrl}; group B is rule-based. ${r.notes.map((n) => n[o.lang]).join(' ')}`);
  if ((downgraded.length || outcomes.some((r) => r.status === 'rejected')) && !process.exitCode) process.exitCode = EXIT_ERROR;
}

const paintErr = (s: string) => styleText('gray', s, { stream: process.stderr });

// `visiblehound ... | head` closes the pipe early; that is not an error.
process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(); throw e; });

const program = new Command('visiblehound').version(VERSION).description('AI-readability audit: can AI crawlers get in, and can they read your site?');

program.command('audit').argument('<domain>', 'domain or URL').description('audit a site')
  .option('--pages <n>', 'maximum pages to sample', integer(1, 500), 50)
  .option('--format <list>', `write report files: ${FORMATS.join(',')}`, csv)
  .option('--out <path>', 'report path without extension')
  .option('--json', 'print JSON to stdout instead of the summary')
  .addOption(langOption())
  .option('--compare <domains>', 'competitor domains, comma separated', csv, [])
  .option('--min-score <n>', 'exit 1 when the score is lower or unavailable', integer(0, 100))
  .option('--fail-on-flag', 'exit 1 on any confirmed red flag (suspected ones only warn)')
  .option('--deep', 'judge content with Claude using your own credentials; sends page text to the Anthropic API')
  .option('--deep-pages <n>', 'pages to judge with --deep', integer(1, 50), 5)
  .option('--model <id>', 'Claude model for --deep')
  .option('--crawlers <file>', 'crawler override file')
  .option('--weights <file>', 'JSON file with check weights')
  .option('--no-probe', 'skip fetches with crawler user agents')
  .option('--ignore-robots', 'read pages robots.txt disallows for this tool (only for a site you own)')
  .addOption(privateOption())
  .action(runAudit);

const fix = program.command('fix').description('generate files to review and paste');
const policy = (name: string) => new Option(`--${name} <policy>`).choices(['allow', 'block']).default('allow');
fix.command('robots').argument('[domain]', 'existing site whose * rules should be kept').description('robots.txt rules for AI crawlers')
  .addOption(policy('search')).addOption(policy('training')).addOption(policy('user')).addOption(langOption()).addOption(privateOption())
  .action(async (domain: string | undefined, o: RobotsChoice & { lang: Lang; allowPrivate?: boolean }) => {
    const existing = domain ? await fetchRobots(normalizeTarget(domain), policyOf(o)) : '';
    if (!domain) warn(o.lang === 'zh' ? '未给出域名：若现有 robots.txt 的 * 组有 Disallow，请自行复制到放行组，具名组不会继承它们' : 'No domain given: copy any Disallow rules from your * group into the allow groups, because named groups do not inherit them');
    process.stdout.write(robotsSnippet(o, o.lang, existing));
  });
fix.command('llms').argument('<domain>').description('llms.txt draft (hygiene only: not shown to raise citations)')
  .option('--pages <n>', 'maximum pages to list', integer(1, 100), 20).addOption(langOption()).addOption(privateOption())
  .action(async (domain: string, o: { pages: number; lang: Lang; allowPrivate?: boolean }) => {
    process.stdout.write(await llmsDraft(normalizeTarget(domain), o.lang, policyOf(o), o.pages));
  });

const crawlers = program.command('crawlers').description('show or update the crawler list');
crawlers.command('list').description('print the active list').action(async () => {
  const list = await loadCrawlers();
  log(`${list.source}${isStale(list) ? ' (over 90 days old)' : ''}`);
  for (const c of list.crawlers) log(`${c.core ? '*' : ' '} ${c.purpose.padEnd(9)} ${c.token}${c.vendor ? ` (${c.vendor})` : ''}`);
});
crawlers.command('update').description('download the community list (ai.robots.txt)').option('--url <url>', 'list URL', COMMUNITY_URL)
  .action(async (o: { url: string }) => {
    const fetcher = new Fetcher(policyOf({}));
    try {
      const r = await fetcher.get(o.url);
      if (r.status !== 200) throw new Error(`${o.url}: ${r.error ?? `HTTP ${r.status}`}`);
      const list = parseCommunityList(JSON.parse(r.text), new Date().toISOString().slice(0, 10));
      await mkdir(configDir, { recursive: true });
      await writeFile(communityFile, JSON.stringify(list, null, 2));
      log(`${list.crawlers.length} crawlers → ${communityFile}`);
    } finally {
      fetcher.close();
    }
  });

program.command('ci-template').description('print a GitHub Actions workflow').action(async () => {
  process.stdout.write(await readFile(join(import.meta.dirname, '../templates/github-action.yml'), 'utf8'));
});

program.exitOverride((e) => process.exit(e.exitCode ? EXIT_ERROR : 0));
for (const c of [...program.commands, ...program.commands.flatMap((x) => x.commands)]) c.exitOverride((e) => process.exit(e.exitCode ? EXIT_ERROR : 0));
program.parseAsync().catch((e: Error) => {
  warn(`Error: ${e.message}`);
  process.exitCode = EXIT_ERROR;
});
