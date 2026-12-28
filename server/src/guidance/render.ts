import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Browser, BrowserContext, LaunchOptions } from 'playwright-core';

/**
 * Runs a documentation page's own scripts in a headless browser, for pages that build their
 * navigation or text with JavaScript. The browser is one already on the computer; nothing is
 * downloaded. It starts empty (no cookies, no profile) and is closed after each question.
 */

/** Longest a page may take to load, and then to go quiet. */
const LOAD_MS = 8_000;
const QUIET_MS = 3_000;
const SETTLE_MS = 2_000;

/** The version is pinned in package.json, because each one looks for its own browser build. */
export const INSTALL_BROWSER = 'npx -y playwright-core@1.66.1 install chromium-headless-shell';

/** Not needed to read text. Stylesheets are loaded, because some sites wait for them before showing anything. */
const SKIPPED_RESOURCES = new Set(['image', 'media', 'font', 'ping']);

export interface RenderedPage {
  html: string;
  /** The address after the scripts ran, which a client-side router may have changed. */
  url: string;
  /** Other pages the scripts tried to open. They are not opened. */
  navigations: string[];
}

/**
 * Certificates the user added for Node (NODE_EXTRA_CA_CERTS, common on company networks) as the
 * browser flag that accepts them, so the browser trusts what the server's own requests trust.
 */
function extraCertificates(): string[] {
  const file = process.env.NODE_EXTRA_CA_CERTS;
  if (!file) return [];
  try {
    const pems = readFileSync(file, 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
    const pins = pems.map((pem) =>
      createHash('sha256').update(new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' })).digest('base64'),
    );
    return pins.length ? [`--ignore-certificate-errors-spki-list=${pins.join(',')}`] : [];
  } catch {
    return [];
  }
}

export class Renderer {
  private constructor(
    private readonly browser: Browser,
    private readonly context: BrowserContext,
  ) {}

  /** Starts a browser: the one installed for Playwright, else Chrome, else Edge. Throws saying why none started. */
  static async start(): Promise<Renderer> {
    // Loaded only when a page needs it, so other setups never pay for it.
    const { chromium } = await import('playwright-core');
    const common: LaunchOptions = { headless: true, chromiumSandbox: true, args: extraCertificates(), timeout: 15_000 };
    const reasons: string[] = [];
    for (const channel of [undefined, 'chrome', 'msedge']) {
      let browser: Browser | undefined;
      try {
        browser = await chromium.launch({ ...common, ...(channel ? { channel } : {}) });
        const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
        // Each page has its own rules (see render). This covers what they do not: windows a page opens, and sockets.
        await context.route('**/*', (route) => route.abort());
        await context.routeWebSocket(/.*/, (socket) => socket.close());
        return new Renderer(browser, context);
      } catch (err) {
        await browser?.close().catch(() => {});
        reasons.push((err as Error).message);
      }
    }
    // "Not found" is the ordinary case; anything else, such as a blocked sandbox, is worth repeating.
    const other = reasons.find((r) => !/Executable doesn't exist|is not found at|not supported/i.test(r));
    console.error('No browser could be started to run page scripts:', reasons.join('\n'));
    throw new Error(
      other
        ? `a browser was found but did not start (${other.split('\n')[0]})`
        : `no Chrome, Edge or Playwright browser was found. Install Google Chrome, or run: ${INSTALL_BROWSER}`,
    );
  }

  /**
   * Loads HTML that was already fetched, at its own address, and returns it after its scripts ran.
   * The document is not requested again, and the page cannot take the browser to another one.
   */
  async render(url: string, html: string, msLeft: number): Promise<RenderedPage> {
    const page = await this.context.newPage();
    const navigations: string[] = [];
    try {
      let served = false;
      let leave = () => {};
      const left = new Promise<void>((resolve) => (leave = resolve));
      page.on('popup', (popup) => void popup.close().catch(() => {}));
      await page.route('**/*', async (route) => {
        const request = route.request();
        if (request.isNavigationRequest()) {
          if (request.frame() === page.mainFrame()) {
            if (!served) {
              served = true;
              return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
            }
            navigations.push(request.url());
            leave();
            // "No content" leaves the page as it is; aborting would replace it with an error page.
            return route.fulfill({ status: 204 });
          }
          return route.abort();
        }
        if (SKIPPED_RESOURCES.has(request.resourceType()) || !request.url().startsWith('https:')) return route.abort();
        return route.continue();
      });
      const within = (ms: number) => Math.max(1, Math.min(ms, msLeft));
      const started = Date.now();
      try {
        const loaded = page.goto(url, { waitUntil: 'domcontentloaded', timeout: within(LOAD_MS) });
        loaded.catch(() => {});
        await Promise.race([loaded, left]);
      } catch (err) {
        // A script that opens another page at once interrupts the load; where it went is the useful part.
        if (navigations.length) return { html, url, navigations };
        throw err;
      }
      // A page that never goes quiet (polling, analytics) is read as it is.
      const quiet = page.waitForLoadState('networkidle', { timeout: within(QUIET_MS) }).catch(() => {});
      // Nor does one whose attempt to leave was stopped.
      await Promise.race([quiet, left]);
      let length = -1;
      for (const until = Date.now() + within(SETTLE_MS); Date.now() < until && Date.now() - started < msLeft; ) {
        const now = await page.evaluate('document.documentElement.innerHTML.length').then(Number);
        if (now === length) break;
        length = now;
        await page.waitForTimeout(250);
      }
      return { html: await page.content(), url: page.url(), navigations };
    } finally {
      await page.close().catch(() => {});
    }
  }

  async close(): Promise<void> {
    await this.browser.close().catch(() => {});
  }
}
