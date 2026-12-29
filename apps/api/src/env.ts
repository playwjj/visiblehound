import type { FetchPolicy } from '@visiblehound/core';

const e = process.env;
const on = (v: string | undefined) => v === '1' || v === 'true';

export const env = {
  databaseUrl: e.DATABASE_URL ?? '',
  port: Number(e.PORT ?? 8080),
  appUrl: (e.APP_URL ?? `http://localhost:${e.PORT ?? 8080}`).replace(/\/+$/, ''),
  dataDir: e.DATA_DIR ?? './data',
  webDir: e.WEB_DIR ?? '',
  /** Directory of mounted access logs; sites pick files inside it by pattern. */
  logDir: e.LOG_DIR ?? '',
  smtpUrl: e.SMTP_URL ?? '',
  mailFrom: e.MAIL_FROM ?? '',
  trustProxy: e.TRUST_PROXY ?? 'loopback, linklocal, uniquelocal',
  uploadLimit: Number(e.UPLOAD_LIMIT_MB ?? 512) * 1024 * 1024,
  workers: e.WORKERS === '0' ? 0 : Number(e.WORKERS ?? 2),
};

/** Strict by default: a server that audits arbitrary URLs must not reach its own network. */
export const policy: FetchPolicy = { allowPrivate: on(e.ALLOW_PRIVATE_TARGETS), allowFakeIp: on(e.ALLOW_FAKE_IP) };
