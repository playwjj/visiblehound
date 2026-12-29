import { ElMessage } from 'element-plus';
import { lang } from './i18n.ts';

export interface Site {
  id: number; name: string; url: string; competitors: string[]; maxPages: number; ownSite: boolean; schedule: 'off' | 'daily' | 'weekly'; nextAuditAt: string | null;
  alertDrop: number; alertEmail: string | null; hasWebhook: boolean; logPattern: string | null; logError: string | null; cfZoneId: string | null; hasCfToken: boolean; cfError: string | null;
}
export type AuditState = 'queued' | 'running' | 'done' | 'failed';
export interface Flag { id: string; confidence: 'confirmed' | 'suspected' }
export interface SiteRow extends Site { status: AuditState | null; last: { id: number; total: number | null; flags: Flag[]; finished_at: string } | null; previousTotal: number | null }
export interface AuditRow {
  id: number; status: AuditState; origin: 'manual' | 'schedule'; total: number | null; a: number | null; b: number | null; c: number | null; flags: Flag[]; tool_version: string | null; error: string | null;
  share_token: string | null; created_at: string; finished_at: string | null;
}
export interface Insights {
  channel: 'log' | 'cloudflare'; channels: string[]; from: string; days: number;
  coverage: { day: string; requests: number; truncated: boolean }[];
  crawlers: { token: string; vendor: string; purpose: string; core: boolean; genuine: number; verified: number; spoofed: number; ok: number; denied: number; notFound: number; serverError: number }[];
  statuses: Record<string, number>;
  daily: { day: string; token: string; purpose: string; hits: number }[];
  pages: { path: string; hits: number; crawlers: number }[];
  referrals: { day: string; platform: string; hits: number }[];
  landing: { path: string; hits: number }[];
  referralsAvailable: boolean;
  findings: { level: 'good' | 'info' | 'warn' | 'bad'; token?: string; message: { zh: string; en: string } }[];
}
export interface LogSource { id: number; kind: 'upload' | 'watch' | 'cloudflare'; name: string; line_count: number; skipped: number; first_at: string | null; last_at: string | null; overlaps: string[] }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const ZH: [RegExp, string][] = [
  [/^Please sign in/, '请重新登录'], [/^Wrong password/, '密码错误'], [/^Wrong setup code/, '初始化码错误'], [/^Too many attempts/, '尝试次数过多，请 15 分钟后再试'],
  [/^An audit is already running/, '该站点正在审计中'], [/^This file was already imported/, '这个文件已经导入过'], [/^No line could be read/, '没有一行属于本站或能被识别。支持 nginx/Apache combined、vhost_combined、JSON 行和 Cloudflare Logpush'],
  [/^The file is empty/, '文件是空的'], [/^The gzip file is damaged/, 'gzip 文件已损坏'], [/^Mount a log directory/, '请先挂载日志目录并设置 LOG_DIR'], [/^Save a webhook/, '请先保存 webhook 或邮箱'],
  [/^PDF needs Chrome/, '生成 PDF 需要 Chrome 或 Chromium，Docker 镜像已自带'], [/^File is larger than (.*)/, '文件超过 $1'], [/^Configure a log file/, '请先配置日志文件或 Cloudflare'],
];
export const say = (message: string) => {
  if (lang.value === 'zh') for (const [re, zh] of ZH) if (re.test(message)) return message.replace(new RegExp(`${re.source}.*`), zh);
  return message;
};

let onSignedOut = () => {};
export const whenSignedOut = (fn: () => void) => { onSignedOut = fn; };

export async function api<T = void>(method: string, path: string, body?: unknown): Promise<T> {
  const file = body instanceof Blob;
  const r = await fetch(`/api${path}`, {
    method, ...(body !== undefined && { headers: { 'content-type': file ? 'application/octet-stream' : 'application/json' }, body: file ? body : JSON.stringify(body) }),
  });
  if (r.status === 204) return undefined as T;
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    if (r.status === 401 && path !== '/login') onSignedOut();
    throw new ApiError(say(data?.error || `HTTP ${r.status}`), r.status);
  }
  return data as T;
}

/** Runs an action and shows its error; resolves to whether it worked. */
export async function attempt(fn: () => Promise<unknown>, done?: string): Promise<boolean> {
  try {
    await fn();
    if (done) ElMessage.success(done);
    return true;
  } catch (e) {
    ElMessage.error({ message: (e as Error).message, duration: 6000, showClose: true });
    return false;
  }
}
