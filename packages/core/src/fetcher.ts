import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import zlib from 'node:zlib';
import ipaddr from 'ipaddr.js';
import { USER_AGENT } from './version.ts';

export class BlockedAddressError extends Error {}

export interface FetchPolicy {
  /** Allow loopback/private targets. Only for a local CLI auditing a dev server; never for a server. */
  allowPrivate?: boolean;
  /** Allow 198.18.0.0/15, which local proxies (Clash, Surge...) return as "fake IP" DNS answers. */
  allowFakeIp?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Minimum gap between request starts to the same host. */
  minIntervalMs?: number;
}

export interface FetchResult {
  url: string;
  finalUrl: string;
  /** 0 when no response was received. */
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  text: string;
  redirects: { url: string; status: number }[];
  /** Time to response headers of the final hop. */
  ttfbMs: number;
  truncated: boolean;
  error?: string;
}

const TRANSIENT = new Set(['ECONNRESET', 'EPROTO', 'EPIPE', 'EAI_AGAIN']);
const FAKE_IP = ipaddr.parseCIDR('198.18.0.0/15');

export function isAddressAllowed(address: string, policy: FetchPolicy = {}): boolean {
  if (policy.allowPrivate) return true;
  let ip: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    ip = ipaddr.process(address); // unwraps IPv4-mapped IPv6
  } catch {
    return false;
  }
  if (policy.allowFakeIp && ip.kind() === 'ipv4' && ip.match(FAKE_IP)) return true;
  return ip.range() === 'unicast';
}

/**
 * Validation happens inside the socket's own lookup, so the address that is checked is the
 * address that is connected to: a rebinding DNS server gets no second answer.
 */
function guardedLookup(policy: FetchPolicy): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, result) => {
      const addresses = result as unknown as LookupAddress[];
      if (err) return callback(err, '', 0);
      const bad = addresses.find((a) => !isAddressAllowed(a.address, policy));
      const first = addresses[0];
      if (bad || !first) {
        return callback(new BlockedAddressError(`${hostname} resolves to a non-public address (${bad?.address ?? 'none'})`), '', 0);
      }
      if (options.all) return callback(null, addresses as never);
      callback(null, first.address, first.family);
    });
  };
}

export function assertUrlAllowed(url: URL, policy: FetchPolicy = {}): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BlockedAddressError(`Protocol not allowed: ${url.protocol}`);
  if (url.username || url.password) throw new BlockedAddressError('Credentials in URLs are not allowed');
  // Literal addresses never reach the lookup hook.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isAddressAllowed(host, policy)) throw new BlockedAddressError(`Address not allowed: ${host}`);
}

function decode(body: Buffer, contentType: string): string {
  const head = body.subarray(0, 2048).toString('latin1');
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

interface Hop { status: number; headers: http.IncomingHttpHeaders; body: Buffer; truncated: boolean; ttfbMs: number }

export class Fetcher {
  readonly policy: Required<FetchPolicy>;
  private readonly lookup: LookupFunction;
  private readonly agents: { http: http.Agent; https: https.Agent };
  private readonly nextSlot = new Map<string, number>();
  private readonly intervals = new Map<string, number>();
  private readonly stop = new AbortController();

  constructor(policy: FetchPolicy = {}) {
    this.policy = {
      allowPrivate: false, allowFakeIp: false, timeoutMs: 15_000, maxBytes: 5 * 1024 * 1024,
      maxRedirects: 5, minIntervalMs: 500, ...policy,
    };
    this.lookup = guardedLookup(this.policy);
    const opts = { keepAlive: true, maxSockets: 3 };
    this.agents = { http: new http.Agent(opts), https: new https.Agent(opts) };
  }

  get closed(): boolean {
    return this.stop.signal.aborted;
  }

  /** Requests that are waiting or under way end with an error; later ones are not sent. */
  close(): void {
    this.stop.abort();
    this.agents.http.destroy();
    this.agents.https.destroy();
  }

  /** Slow down for a host (robots.txt Crawl-delay). Never speeds up. */
  setInterval(host: string, ms: number): void {
    this.intervals.set(host, Math.max(ms, this.policy.minIntervalMs));
  }

  private async throttle(host: string): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextSlot.get(host) ?? 0);
    this.nextSlot.set(host, at + (this.intervals.get(host) ?? this.policy.minIntervalMs));
    this.stop.signal.throwIfAborted();
    if (at > now) await sleep(at - now, undefined, { signal: this.stop.signal });
  }

  /** Never throws: failures come back as status 0 with `error` set. */
  get(input: string, userAgent = USER_AGENT): Promise<FetchResult> {
    return this.fetch(input, { 'user-agent': userAgent });
  }

  /** JSON POST under the same address policy. Redirects are not followed, so headers cannot leak to another host. */
  post(input: string, body: unknown, headers: Record<string, string> = {}): Promise<FetchResult> {
    return this.fetch(input, { 'user-agent': USER_AGENT, 'content-type': 'application/json', ...headers }, JSON.stringify(body));
  }

  private async fetch(input: string, headers: Record<string, string>, body?: string): Promise<FetchResult> {
    const result: FetchResult = {
      url: input, finalUrl: input, status: 0, headers: {}, body: Buffer.alloc(0), text: '', redirects: [], ttfbMs: 0, truncated: false,
    };
    try {
      let url = new URL(input);
      for (;;) {
        assertUrlAllowed(url, this.policy);
        await this.throttle(url.host);
        const hop = await this.hop(url, headers, body).catch(async (e: NodeJS.ErrnoException) => {
          // One retry for dropped connections and handshakes; timeouts and refused addresses are final.
          if (body !== undefined || !TRANSIENT.has(e.code ?? '')) throw e;
          await this.throttle(url.host);
          return this.hop(url, headers);
        });
        const location = hop.headers.location;
        if (hop.status >= 300 && hop.status < 400 && location && body === undefined) {
          result.redirects.push({ url: url.href, status: hop.status });
          if (result.redirects.length > this.policy.maxRedirects) throw new Error(`More than ${this.policy.maxRedirects} redirects`);
          url = new URL(location, url);
          continue;
        }
        return { ...result, ...hop, finalUrl: url.href, text: decode(hop.body, String(hop.headers['content-type'] ?? '')) };
      }
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      return { ...result, error: this.closed ? 'Stopped' : err.message || err.code || String(e) };
    }
  }

  private hop(url: URL, headers: Record<string, string>, body?: string): Promise<Hop> {
    const { timeoutMs, maxBytes } = this.policy;
    const secure = url.protocol === 'https:';
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const timeout = AbortSignal.timeout(timeoutMs); // whole-hop deadline, so a drip-feed cannot hold us
      const signal = AbortSignal.any([timeout, this.stop.signal]);
      const fail = (e: Error) => reject(timeout.aborted ? new Error(`Timed out after ${timeoutMs} ms`) : e);
      const req = (secure ? https : http).request(url, {
        method: body === undefined ? 'GET' : 'POST',
        agent: secure ? this.agents.https : this.agents.http,
        lookup: this.lookup,
        signal,
        headers: {
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
          'accept-encoding': 'gzip, br, deflate',
          ...headers,
          ...(body !== undefined && { 'content-length': String(Buffer.byteLength(body)) }),
        },
      }, (res) => {
        const ttfbMs = Math.round(performance.now() - started);
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        const finish = (truncated: boolean) => {
          if (done) return;
          done = true;
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), truncated, ttfbMs });
        };
        const decoders: Record<string, () => zlib.Gunzip> = {
          gzip: zlib.createGunzip, 'x-gzip': zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress as never,
        };
        const decoder = decoders[String(res.headers['content-encoding'] ?? '').toLowerCase()]?.();
        const stream: Readable = decoder ? res.pipe(decoder) : res;
        res.on('error', (e) => { if (!done) fail(e); });
        stream.on('error', (e) => { if (!done) fail(e); });
        stream.on('end', () => finish(false));
        // Counts decompressed bytes, so a compression bomb stops here too.
        stream.on('data', (c: Buffer) => {
          if (done) return;
          const room = maxBytes - size;
          size += c.length;
          chunks.push(c.length > room ? c.subarray(0, room) : c);
          if (size > maxBytes) {
            finish(true);
            res.destroy();
            decoder?.destroy();
          }
        });
      });
      req.on('error', fail);
      req.end(body);
    });
  }
}
