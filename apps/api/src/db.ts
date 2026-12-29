import { Kysely, Migrator, MysqlDialect, sql, type ColumnType, type Generated, type Migration } from 'kysely';
import { createPool } from 'mysql2';

type Created = Generated<Date>;
/** Nullable column that starts empty. */
type Later<T> = ColumnType<T | null, T | null | undefined, T | null>;
type Flag = ColumnType<number, number | undefined, number>;

export type Channel = 'log' | 'cloudflare';
export type Schedule = 'off' | 'daily' | 'weekly';

export interface SitesTable {
  id: Generated<number>;
  name: string;
  url: string;
  /** JSON array of competitor domains. */
  competitors: string;
  max_pages: number;
  own_site: Flag;
  schedule: Schedule;
  next_audit_at: Later<Date>;
  alert_drop: number;
  webhook_sealed: Later<string>;
  alert_email: Later<string>;
  log_pattern: Later<string>;
  logs_next_at: Later<Date>;
  log_error: Later<string>;
  cf_zone_id: Later<string>;
  cf_token_sealed: Later<string>;
  cf_next_at: Later<Date>;
  cf_error: Later<string>;
  /** Set when the plan hides the referring host. */
  cf_no_referrals: Flag;
  created_at: Created;
}
export interface AuditsTable {
  id: Generated<number>;
  site_id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  origin: 'manual' | 'schedule';
  total: Later<number>;
  score_a: Later<string>;
  score_b: Later<string>;
  score_c: Later<string>;
  flags: Later<string>;
  tool_version: Later<string>;
  /** JSON array of AuditReport: the site first, then competitors. */
  report: Later<string>;
  error: Later<string>;
  share_token: Later<string>;
  created_at: Created;
  finished_at: Later<Date>;
}
export interface JobsTable {
  id: Generated<number>;
  kind: 'audit' | 'logs' | 'cloudflare';
  site_id: number;
  audit_id: Later<number>;
  run_at: Date;
  attempts: Generated<number>;
  locked_until: Later<Date>;
}
export interface LogSourcesTable {
  id: Generated<number>;
  site_id: number;
  kind: 'upload' | 'watch' | 'cloudflare';
  name: string;
  fingerprint: string;
  read_offset: Generated<number>;
  line_count: Generated<number>;
  skipped: Generated<number>;
  first_at: Later<Date>;
  last_at: Later<Date>;
  created_at: Created;
}
export interface CrawlerHitsTable {
  source_id: number; site_id: number; channel: Channel; day: string; token: string;
  verified: 'yes' | 'no' | 'unknown'; status: number; path_hash: string; path: string; hits: number;
}
export interface ReferralHitsTable { source_id: number; site_id: number; channel: Channel; day: string; platform: string; path_hash: string; path: string; hits: number }
/** Days a source covers, so "no visits" can be told apart from "no data". */
export interface LogDaysTable { source_id: number; site_id: number; channel: Channel; day: string; requests: number; truncated: Flag }

export interface Database {
  settings: { name: string; value: string };
  sessions: { token_hash: string; expires_at: Date };
  sites: SitesTable;
  audits: AuditsTable;
  jobs: JobsTable;
  log_sources: LogSourcesTable;
  crawler_hits: CrawlerHitsTable;
  referral_hits: ReferralHitsTable;
  log_days: LogDaysTable;
}
export type Db = Kysely<Database>;
export const DB = Symbol('DB');

export function createDb(url: string): Db {
  if (!url) throw new Error('DATABASE_URL is not set');
  const u = new URL(url);
  const pool = createPool({
    host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    database: u.pathname.slice(1), connectionLimit: 10, charset: 'utf8mb4', timezone: 'Z', dateStrings: ['DATE'],
  });
  pool.on('connection', (c) => c.query("SET time_zone = '+00:00'"));
  return new Kysely<Database>({ dialect: new MysqlDialect({ pool: pool as never }) });
}

const migrations: Record<string, Migration> = {
  '001_initial': {
    async up(db: Kysely<unknown>) {
      const tables = [
        `CREATE TABLE settings (name VARCHAR(64) PRIMARY KEY, value LONGTEXT NOT NULL)`,
        `CREATE TABLE sessions (token_hash CHAR(64) PRIMARY KEY, expires_at DATETIME NOT NULL, KEY (expires_at))`,
        `CREATE TABLE sites (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL, url VARCHAR(500) NOT NULL, competitors TEXT NOT NULL,
          max_pages SMALLINT UNSIGNED NOT NULL, own_site TINYINT(1) NOT NULL DEFAULT 0,
          schedule ENUM('off','daily','weekly') NOT NULL, next_audit_at DATETIME NULL, alert_drop TINYINT UNSIGNED NOT NULL,
          webhook_sealed TEXT NULL, alert_email VARCHAR(254) NULL,
          log_pattern VARCHAR(200) NULL, logs_next_at DATETIME NULL, log_error TEXT NULL,
          cf_zone_id CHAR(32) NULL, cf_token_sealed TEXT NULL, cf_next_at DATETIME NULL, cf_error TEXT NULL, cf_no_referrals TINYINT(1) NOT NULL DEFAULT 0,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY (next_audit_at), KEY (logs_next_at), KEY (cf_next_at))`,
        `CREATE TABLE audits (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, site_id INT UNSIGNED NOT NULL, status ENUM('queued','running','done','failed') NOT NULL,
          origin ENUM('manual','schedule') NOT NULL, total TINYINT UNSIGNED NULL, score_a DECIMAL(5,1) NULL, score_b DECIMAL(5,1) NULL, score_c DECIMAL(5,1) NULL,
          flags TEXT NULL, tool_version VARCHAR(20) NULL, report LONGTEXT NULL, error TEXT NULL, share_token CHAR(43) CHARACTER SET ascii COLLATE ascii_bin NULL UNIQUE,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, finished_at DATETIME NULL, KEY (site_id, id),
          FOREIGN KEY (site_id) REFERENCES sites (id) ON DELETE CASCADE)`,
        `CREATE TABLE jobs (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, kind ENUM('audit','logs','cloudflare') NOT NULL, site_id INT UNSIGNED NOT NULL, audit_id INT UNSIGNED NULL,
          run_at DATETIME NOT NULL, attempts TINYINT UNSIGNED NOT NULL DEFAULT 0, locked_until DATETIME NULL, KEY (run_at),
          FOREIGN KEY (site_id) REFERENCES sites (id) ON DELETE CASCADE, FOREIGN KEY (audit_id) REFERENCES audits (id) ON DELETE CASCADE)`,
        `CREATE TABLE log_sources (
          id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, site_id INT UNSIGNED NOT NULL, kind ENUM('upload','watch','cloudflare') NOT NULL, name VARCHAR(255) NOT NULL,
          fingerprint CHAR(64) NOT NULL, read_offset BIGINT UNSIGNED NOT NULL DEFAULT 0, line_count BIGINT UNSIGNED NOT NULL DEFAULT 0, skipped BIGINT UNSIGNED NOT NULL DEFAULT 0,
          first_at DATETIME NULL, last_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY (site_id, kind, fingerprint),
          FOREIGN KEY (site_id) REFERENCES sites (id) ON DELETE CASCADE)`,
        `CREATE TABLE crawler_hits (
          source_id INT UNSIGNED NOT NULL, site_id INT UNSIGNED NOT NULL, channel ENUM('log','cloudflare') NOT NULL, day DATE NOT NULL, token VARCHAR(64) NOT NULL,
          verified ENUM('yes','no','unknown') NOT NULL, status SMALLINT UNSIGNED NOT NULL, path_hash CHAR(32) CHARACTER SET ascii NOT NULL, path VARCHAR(512) NOT NULL, hits BIGINT UNSIGNED NOT NULL,
          PRIMARY KEY (source_id, day, token, verified, status, path_hash), KEY (site_id, channel, day), FOREIGN KEY (source_id) REFERENCES log_sources (id) ON DELETE CASCADE)`,
        `CREATE TABLE referral_hits (
          source_id INT UNSIGNED NOT NULL, site_id INT UNSIGNED NOT NULL, channel ENUM('log','cloudflare') NOT NULL, day DATE NOT NULL, platform VARCHAR(40) NOT NULL,
          path_hash CHAR(32) CHARACTER SET ascii NOT NULL, path VARCHAR(512) NOT NULL, hits BIGINT UNSIGNED NOT NULL,
          PRIMARY KEY (source_id, day, platform, path_hash), KEY (site_id, channel, day), FOREIGN KEY (source_id) REFERENCES log_sources (id) ON DELETE CASCADE)`,
        `CREATE TABLE log_days (
          source_id INT UNSIGNED NOT NULL, site_id INT UNSIGNED NOT NULL, channel ENUM('log','cloudflare') NOT NULL, day DATE NOT NULL, requests BIGINT UNSIGNED NOT NULL,
          truncated TINYINT(1) NOT NULL DEFAULT 0, PRIMARY KEY (source_id, day), KEY (site_id, channel, day), FOREIGN KEY (source_id) REFERENCES log_sources (id) ON DELETE CASCADE)`,
      ];
      for (const t of tables) await sql.raw(`${t} ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`).execute(db);
    },
  },
};

export async function migrate(db: Db): Promise<void> {
  const { error } = await new Migrator({ db, provider: { getMigrations: async () => migrations } }).migrateToLatest();
  if (error) throw error;
}
