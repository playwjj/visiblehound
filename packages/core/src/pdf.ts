import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'chrome'];

export async function findChrome(): Promise<string | null> {
  const env = process.env;
  const candidates = [
    env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ...[env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)
      .flatMap((d) => [join(d!, 'Google/Chrome/Application/chrome.exe'), join(d!, 'Microsoft/Edge/Application/msedge.exe')]),
    ...(env.PATH ?? '').split(delimiter).flatMap((d) => NAMES.map((n) => join(d, n))),
  ];
  for (const c of candidates) {
    if (c && (await access(c).then(() => true, () => false))) return c;
  }
  return null;
}

/** Prints with the locally installed Chrome in a throwaway profile. */
export async function htmlToPdf(html: string, output: string, chrome: string): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'visiblehound-'));
  try {
    const page = join(dir, 'report.html');
    await writeFile(page, html);
    await rm(output, { force: true }); // so a stale file cannot pass for a fresh one
    await promisify(execFile)(chrome, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-pdf-header-footer',
      // Chrome's own sandbox needs privileges most containers lack; the page is script-free and self-made.
      ...(process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
      `--user-data-dir=${join(dir, 'profile')}`, `--print-to-pdf=${resolve(output)}`, pathToFileURL(page).href,
    ], { timeout: 60_000 });
    if (!(await stat(output)).size) throw new Error('Chrome wrote an empty PDF');
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
