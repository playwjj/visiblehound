import { randomInt } from 'node:crypto';
import {
  Body, Controller, ConflictException, ForbiddenException, Get, HttpCode, HttpException, Inject, Injectable, Post, Req, Res,
  SetMetadata, UnauthorizedException, type CanActivate, type ExecutionContext, type OnModuleInit,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { DB, type Db } from './db.ts';
import { env } from './env.ts';
import { parse } from './http.ts';
import { hashPassword, newToken, sha256, verifyPassword } from './secrets.ts';
import { Settings } from './settings.ts';

const COOKIE = 'vh_session';
const SESSION_MS = 7 * 86_400_000;
const PUBLIC = 'public';
export const Public = () => SetMetadata(PUBLIC, true);

const Password = z.string().min(10).max(200);

@Injectable()
export class Auth implements OnModuleInit {
  private setupCode: string | null = null;
  private readonly attempts = new Map<string, { count: number; until: number }>();

  constructor(@Inject(DB) private readonly db: Db, @Inject(Settings) private readonly settings: Settings) {}

  async onModuleInit(): Promise<void> {
    if (await this.settings.get('password')) return;
    // Whoever can read the server log owns the instance; a stranger who finds the page first does not.
    this.setupCode = Array.from({ length: 10 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');
    console.log(`First run. Open ${env.appUrl} and enter this setup code: ${this.setupCode}`);
  }

  needsSetup(): boolean {
    return this.setupCode !== null;
  }

  limit(ip: string): void {
    const now = Date.now();
    if (this.attempts.size > 10_000) this.attempts.clear();
    for (const [key, max] of [[ip, 10], ['*', 100]] as const) {
      const a = this.attempts.get(key);
      const cur = a && a.until > now ? a : { count: 0, until: now + 15 * 60_000 };
      if (++cur.count > max) throw new HttpException('Too many attempts, try again later', 429);
      this.attempts.set(key, cur);
    }
  }

  async setup(code: string, password: string): Promise<void> {
    if (!this.setupCode) throw new ConflictException('Already set up');
    if (sha256(code.trim().toUpperCase()) !== sha256(this.setupCode)) throw new ForbiddenException('Wrong setup code');
    await this.settings.set('password', await hashPassword(password));
    this.setupCode = null;
  }

  async check(password: string): Promise<boolean> {
    const stored = await this.settings.get<string>('password');
    return !!stored && verifyPassword(password, stored);
  }

  /** Also signs out every other session. */
  async changePassword(password: string): Promise<void> {
    await this.settings.set('password', await hashPassword(password));
    await this.db.deleteFrom('sessions').execute();
  }

  async start(req: Request, res: Response): Promise<void> {
    this.attempts.delete(req.ip ?? '');
    const token = newToken();
    await this.db.deleteFrom('sessions').where('expires_at', '<', new Date()).execute();
    await this.db.insertInto('sessions').values({ token_hash: sha256(token), expires_at: new Date(Date.now() + SESSION_MS) }).execute();
    res.cookie(COOKIE, token, { ...this.cookie(), maxAge: SESSION_MS });
  }

  async end(req: Request, res: Response): Promise<void> {
    const token = this.token(req);
    if (token) await this.db.deleteFrom('sessions').where('token_hash', '=', sha256(token)).execute();
    res.clearCookie(COOKIE, this.cookie());
  }

  async signedIn(req: Request): Promise<boolean> {
    const token = this.token(req);
    if (!token) return false;
    return !!(await this.db.selectFrom('sessions').select('token_hash').where('token_hash', '=', sha256(token)).where('expires_at', '>', new Date()).executeTakeFirst());
  }

  private cookie() {
    return { httpOnly: true, secure: env.appUrl.startsWith('https:'), sameSite: 'strict', path: '/' } as const;
  }
  private token(req: Request): string | null {
    const part = (req.headers.cookie ?? '').split(';').map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE}=`));
    return part?.slice(COOKIE.length + 1) || null;
  }
}

/** Applied globally: a route is private unless it says otherwise. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(Auth) private readonly auth: Auth, @Inject(Reflector) private readonly reflector: Reflector) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.method !== 'GET' && req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(String(req.headers['sec-fetch-site']))) throw new ForbiddenException('Cross-site request refused');
    if (this.reflector.get<boolean>(PUBLIC, ctx.getHandler())) return true;
    if (!(await this.auth.signedIn(req))) throw new UnauthorizedException('Please sign in');
    return true;
  }
}

@Controller('api')
export class AuthController {
  constructor(@Inject(Auth) private readonly auth: Auth) {}

  @Public() @Get('session')
  async session(@Req() req: Request) {
    return { setup: this.auth.needsSetup(), signedIn: await this.auth.signedIn(req) };
  }

  @Public() @Post('setup') @HttpCode(204)
  async setup(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.auth.limit(req.ip ?? '');
    const b = parse(z.object({ code: z.string().max(40), password: Password }), body);
    await this.auth.setup(b.code, b.password);
    await this.auth.start(req, res);
  }

  @Public() @Post('login') @HttpCode(204)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.auth.limit(req.ip ?? '');
    const b = parse(z.object({ password: z.string().max(200) }), body);
    if (!(await this.auth.check(b.password))) throw new UnauthorizedException('Wrong password');
    await this.auth.start(req, res);
  }

  @Post('logout') @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.end(req, res);
  }

  @Post('password') @HttpCode(204)
  async password(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.auth.limit(req.ip ?? '');
    const b = parse(z.object({ current: z.string().max(200), password: Password }), body);
    if (!(await this.auth.check(b.current))) throw new ForbiddenException('Wrong password');
    await this.auth.changePassword(b.password);
    await this.auth.start(req, res);
  }
}
