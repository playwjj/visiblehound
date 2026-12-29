/** Every user-facing string exists in both languages; reports pick one at render time. */
export interface L { zh: string; en: string }
export type Lang = keyof L;
export const l = (zh: string, en: string): L => ({ zh, en });

export type Evidence = 'strong' | 'medium' | 'hygiene';
export type GroupId = 'A' | 'B' | 'C';
export type Status = 'pass' | 'warn' | 'fail' | 'info' | 'unknown';

export interface Check {
  id: string;
  group: GroupId;
  title: L;
  evidence: Evidence;
  status: Status;
  /** 0 means informational: never affects the score. */
  weight: number;
  /** 0..1, or null when it could not be determined (excluded from the score, never guessed). */
  score: number | null;
  summary: L;
  details: L[];
  fix?: L;
}

export interface Veto {
  id: string;
  /** "suspected": an outside observer cannot tell this apart from a WAF verifying crawler IPs. */
  confidence: 'confirmed' | 'suspected';
  message: L;
}

export interface GroupScore { score: number | null; max: number }

export type ProbeOutcome = 'ok' | 'challenge' | 'blocked' | 'rate_limited' | 'error';
export interface Probe { agent: string; url: string; status: number; outcome: ProbeOutcome; error?: string }

export type CrawlerPurpose = 'search' | 'training' | 'user' | 'other';
export type Access = 'allowed' | 'partial' | 'blocked' | 'ambiguous' | 'unknown';
export interface CrawlerAccess {
  token: string; vendor: string; purpose: CrawlerPurpose; access: Access;
  core: boolean; robotsApplies: 'yes' | 'no' | 'unknown';
}

export interface PageSummary { url: string; status: number; title: string; units: number; shell: boolean; noindex: boolean; error?: string }

export interface AuditReport {
  schemaVersion: 1;
  tool: { name: 'visiblehound'; version: string };
  target: string;
  finalUrl: string;
  startedAt: string;
  durationMs: number;
  /** null when the pages could not be read: a made-up number would be worse than none. */
  total: number | null;
  groups: Record<GroupId, GroupScore>;
  customWeights: boolean;
  contentTier: 'rules' | 'deep';
  deep?: { model: string; pages: number; inputTokens: number; outputTokens: number };
  vetoes: Veto[];
  checks: Check[];
  crawlers: CrawlerAccess[];
  crawlerList: { version: string; source: string; stale: boolean };
  probes: Probe[];
  pages: PageSummary[];
  notes: L[];
}
