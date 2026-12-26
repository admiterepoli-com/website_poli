/**
 * Visual regression: renders a page from the legacy reference site and from the
 * current build, and compares full-page screenshots at desktop and mobile width.
 * Each page is then scrolled (to FIRST_SCROLL_Y, then one viewport height at a
 * time to the bottom) and the viewport is compared at every stop, so behaviour
 * that only appears after scrolling is checked too (#174).
 *
 *   npm run build
 *   npm run visual -- cti-vs-is          one page (slug without .html)
 *   npm run visual -- index contact      several pages
 *   npm run visual -- --all              every page in dist/, plus the dynamic STATES below
 *   npm run visual -- --states           only the dynamic states (open menu, modal, dropdowns)
 *   npm run visual -- --keep <slug>      also save the screenshots when the page passes
 *
 * The legacy pages are served with the approved differences of visual.approved.ts
 * applied: the few places where the owner decided the port should look different.
 *
 * Diff images are written to .visual/out/ (gitignored). Exit code 1 if any page
 * differs by more than MAX_DIFF_RATIO.
 *
 * Determinism: time is frozen at FIXED_TIME, animations and transitions are
 * disabled, analytics is blocked, and PDF canvases are hidden (their layout box
 * is still compared, their pixels are not).
 * Before the screenshot it waits for every image and web font; a comparison that
 * fails is captured once more before it counts, so a long --all run is not
 * failed by a page caught before it settled.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, relative, resolve } from 'node:path';
import pixelmatch from 'pixelmatch';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';
import {
  BASE_COMMIT,
  BLOCKED_HOSTS,
  FIRST_SCROLL_Y,
  FIXED_TIME,
  MAX_DIFF_RATIO,
  MAX_SCROLL_SHOTS,
  PIXEL_THRESHOLD,
  SETTLE_MS,
  VIEWPORTS,
} from './visual.config.ts';
import { approvedPage, approvedScript } from './visual.approved.ts';

const ROOT = resolve('.');
const WORK = join(ROOT, '.visual');
const REFERENCE = join(WORK, `reference-${BASE_COMMIT}`);
const OUT = join(WORK, 'out');
const DIST = join(ROOT, 'dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

/** Rebuild the old site from git: legacy/ and public/ of BASE_COMMIT merged into one root. */
function prepareReference(): void {
  if (existsSync(join(REFERENCE, 'index.html'))) return;
  mkdirSync(REFERENCE, { recursive: true });
  for (const dir of ['legacy', 'public']) {
    const tar = execFileSync('git', ['archive', BASE_COMMIT, dir], { maxBuffer: 1024 ** 3 });
    execFileSync('tar', ['-x', '--strip-components=1', '-C', REFERENCE], { input: tar });
  }
}

/** Changes the text of a served file; `name` is its path relative to the site root. */
type Transform = (name: string, text: string) => string;

/** The approved differences, applied to the legacy pages and scripts as they are served. */
const approved: Transform = (name, text) =>
  name.endsWith('.html') ? approvedPage(name.replace(/\.html$/, ''), text) : approvedScript(name, text);

/** Applies the approved differences to every legacy page up front, so an entry that no longer fits stops the run. */
function checkApproved(): void {
  for (const name of readdirSync(REFERENCE)) {
    if (/\.(html|js)$/.test(name)) approved(name, readFileSync(join(REFERENCE, name), 'utf8'));
  }
}

/** Static file server with GitHub Pages style clean URLs. */
function serve(dir: string, transform?: Transform): Promise<Server> {
  const server = createServer((req, res) => {
    const pathname = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidates = [join(dir, rel), join(dir, `${rel}.html`)];
    const file = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
    if (file === undefined || rel.includes('..')) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream');
    res.end(
      transform && /\.(html|js)$/.test(file)
        ? transform(relative(dir, file), readFileSync(file, 'utf8'))
        : readFileSync(file),
    );
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

const port = (server: Server): number => (server.address() as AddressInfo).port;

/** A state of the page reached after load (open menu, open modal, …), compared like the page itself. */
export interface VisualState {
  name: string;
  slug: string;
  viewport: (typeof VIEWPORTS)[number]['name'];
  /** Runs in the page after it has settled; must work on the legacy reference and on the port. */
  act: (page: Page) => Promise<void>;
}

/** Longest real (not page-clock) time to wait for images and fonts before taking the screenshot anyway. */
const ASSET_WAIT_MS = 10_000;

/**
 * Waits until every eagerly loaded <img> has finished (or failed) and web fonts are ready, for at
 * most ASSET_WAIT_MS. Lazy images are skipped: below the fold they never start loading. The page
 * clock is frozen, so the limit is a Node timer, not one inside the page.
 */
async function waitForAssets(page: Page, inViewportOnly = false): Promise<void> {
  const settled = page.evaluate(async (inViewport) => {
    const visible = (img: HTMLImageElement): boolean => {
      const box = img.getBoundingClientRect();
      return box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth;
    };
    const pending = [...document.images].filter(
      (img) => !img.complete && (inViewport ? visible(img) : img.loading !== 'lazy'),
    );
    await Promise.all(
      pending.map(
        (img) =>
          new Promise<void>((done) => {
            img.addEventListener('load', () => done(), { once: true });
            img.addEventListener('error', () => done(), { once: true });
          }),
      ),
    );
    await document.fonts.ready;
  }, inViewportOnly);
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((done) => {
    timer = setTimeout(done, ASSET_WAIT_MS);
  });
  await Promise.race([settled, limit]);
  clearTimeout(timer);
}

/**
 * States reached after load that the per-page screenshots do not show. Each runs the same action
 * on the legacy reference and on the port (both expose the same ids, classes and globals).
 */
const STATES: readonly VisualState[] = [
  { name: 'hamburger-open', slug: 'informatii', viewport: 'mobile', act: (page) => page.click('.hamburger') },
  {
    name: 'auth-modal',
    slug: 'index',
    viewport: 'desktop',
    act: async (page) => {
      await page.waitForFunction(() => typeof window.openModal === 'function');
      await page.evaluate(() => window.openModal?.());
    },
  },
  {
    name: 'subiecte-dropdown',
    slug: 'subiecte',
    viewport: 'desktop',
    act: (page) => page.click('.subiecte-box[data-set="2025"]'),
  },
  {
    name: 'simulari-dropdown',
    slug: 'simulari',
    viewport: 'mobile',
    act: (page) => page.click('.subiecte-box[data-set="arhiva-sim-2"]'),
  },
  {
    name: 'info-cards',
    slug: 'informatii',
    viewport: 'desktop',
    act: (page) => page.click('.info-card >> nth=0'),
  },
];

/** One screenshot of a page: the full page at scroll 0, or the viewport after scrolling to `y`. */
interface Shot {
  /** "full" or "scroll-<y>"; also used in the image file names. */
  name: string;
  png: PNG;
}

/** Scroll stops for a page whose largest scroll offset is maxY: FIRST_SCROLL_Y, then every viewport height, then the bottom. */
function scrollStops(maxY: number, viewportHeight: number): number[] {
  if (maxY <= 0) return [];
  const stops = new Set<number>([Math.min(FIRST_SCROLL_Y, maxY)]);
  for (let y = viewportHeight; y < maxY && stops.size < MAX_SCROLL_SHOTS - 1; y += viewportHeight)
    stops.add(y);
  stops.add(maxY);
  return [...stops].sort((a, b) => a - b);
}

const FREEZE_ID = 'visual-freeze';

/** Turns off animations and transitions and hides PDF pixels. Does nothing if the page is navigating away. */
async function freeze(page: Page): Promise<void> {
  await page
    .evaluate((id) => {
      const style = document.createElement('style');
      style.id = id;
      style.textContent = `*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; scroll-behavior: auto !important; }
      #pdfViewer canvas { visibility: hidden !important; }`;
      document.head.append(style);
    }, FREEZE_ID)
    .catch(() => undefined);
}

async function capture(
  browser: Browser,
  url: string,
  width: number,
  height: number,
  act?: (page: Page) => Promise<void>,
): Promise<Shot[]> {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    locale: 'ro-RO',
    timezoneId: 'Europe/Bucharest',
  });
  await context.route(
    (requestUrl) => BLOCKED_HOSTS.includes(requestUrl.hostname),
    (route) => route.abort(),
  );
  const page = await context.newPage();
  await page.clock.install({ time: new Date(FIXED_TIME) });
  await page.goto(url, { waitUntil: 'load' });
  await freeze(page);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  // Signed-out /profil redirects to / around the load event, which drops the style with the old page.
  if ((await page.locator(`#${FREEZE_ID}`).count()) === 0) await freeze(page);
  await page.clock.runFor(SETTLE_MS);
  await waitForAssets(page);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  if (act) {
    await act(page);
    await page.clock.runFor(1000);
    await waitForAssets(page);
  }
  const shots: Shot[] = [
    { name: 'full', png: PNG.sync.read(await page.screenshot({ fullPage: true, animations: 'disabled' })) },
  ];
  if (!act) {
    // The WhatsApp popup opens 12 s after its script runs, and the two sites start that timer at
    // slightly different page-clock times, so the walk below would catch it at different stops.
    // It is not on the full-page shot either (taken at SETTLE_MS), so it is hidden for the walk.
    await page.addStyleTag({ content: '#newsletter-popup { display: none !important; }' });
    const maxY = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    for (const y of scrollStops(maxY, height)) {
      // The scroll event is dispatched by hand so handlers run now, not on the next real frame;
      // the clock then runs their requestAnimationFrame callbacks and any debounce timers.
      await page.evaluate((top) => {
        window.scrollTo(0, top);
        window.dispatchEvent(new Event('scroll'));
      }, y);
      await page.clock.runFor(500);
      await waitForAssets(page, true);
      await page.clock.runFor(100);
      // Right after a scroll Chromium sometimes leaves a blurred card (backdrop-filter) unpainted, on
      // either site. The first screenshot makes it draw the frame; the second one is compared.
      await page.screenshot({ animations: 'disabled' });
      shots.push({
        name: `scroll-${y}`,
        png: PNG.sync.read(await page.screenshot({ animations: 'disabled' })),
      });
    }
  }
  await context.close();
  return shots;
}

interface Result {
  slug: string;
  viewport: string;
  ok: boolean;
  detail: string;
}

/** Compares one pair of screenshots; returns the share of differing pixels, or null when the sizes differ. */
function comparePair(base: string, before: PNG, after: PNG, keep: boolean): number | null {
  if (before.width !== after.width || before.height !== after.height) {
    writeFileSync(`${base}.legacy.png`, PNG.sync.write(before));
    writeFileSync(`${base}.port.png`, PNG.sync.write(after));
    return null;
  }
  const diff = new PNG({ width: before.width, height: before.height });
  const changed = pixelmatch(before.data, after.data, diff.data, before.width, before.height, {
    threshold: PIXEL_THRESHOLD,
  });
  const ratio = changed / (before.width * before.height);
  if (ratio > MAX_DIFF_RATIO || keep) {
    writeFileSync(`${base}.legacy.png`, PNG.sync.write(before));
    writeFileSync(`${base}.port.png`, PNG.sync.write(after));
    writeFileSync(`${base}.diff.png`, PNG.sync.write(diff));
  }
  return ratio;
}

/** Compares the full-page shot and every scroll stop of one page at one viewport. */
function compare(slug: string, viewport: string, before: Shot[], after: Shot[], keep: boolean): Result {
  const [fullBefore, fullAfter] = [before[0], after[0]];
  if (!fullBefore || !fullAfter) return { slug, viewport, ok: false, detail: 'no screenshot taken' };
  const base = join(OUT, `${slug}.${viewport}`);
  const fullRatio = comparePair(base, fullBefore.png, fullAfter.png, keep);
  if (fullRatio === null) {
    return {
      slug,
      viewport,
      ok: false,
      detail: `page size changed: ${fullBefore.png.width}x${fullBefore.png.height} before, ${fullAfter.png.width}x${fullAfter.png.height} now`,
    };
  }
  const problems: string[] = [];
  if (fullRatio > MAX_DIFF_RATIO) problems.push(`full page ${(fullRatio * 100).toFixed(3)}%`);
  const stopsBefore = before.slice(1);
  const stopsAfter = after.slice(1);
  let worst = 0;
  if (stopsBefore.map((s) => s.name).join() !== stopsAfter.map((s) => s.name).join()) {
    problems.push('scroll stops differ');
  } else {
    stopsBefore.forEach((shot, i) => {
      const other = stopsAfter[i];
      if (!other) return;
      const ratio = comparePair(`${base}.${shot.name}`, shot.png, other.png, keep);
      if (ratio === null || ratio > MAX_DIFF_RATIO) {
        problems.push(`${shot.name} ${ratio === null ? 'size changed' : `${(ratio * 100).toFixed(3)}%`}`);
      }
      if (ratio !== null) worst = Math.max(worst, ratio);
    });
  }
  const summary = `${(fullRatio * 100).toFixed(3)}% of pixels differ; ${stopsBefore.length} scroll stop(s), worst ${(worst * 100).toFixed(3)}%`;
  return {
    slug,
    viewport,
    ok: problems.length === 0,
    detail: problems.length === 0 ? summary : `${problems.join(', ')} (${summary})`,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (!existsSync(join(DIST, 'index.html'))) {
    console.error('visual: dist/ is missing or empty. Run "npm run build" first.');
    process.exit(2);
  }
  const all = readdirSync(DIST)
    .filter((name) => name.endsWith('.html'))
    .map((name) => name.replace(/\.html$/, ''))
    .sort();
  const slugs = args.includes('--all') ? all : args.filter((arg) => !arg.startsWith('--'));
  if (slugs.length === 0 && !args.includes('--states')) {
    console.error('usage: npm run visual -- <slug> [slug ...] | --all | --states');
    process.exit(2);
  }
  const unknown = slugs.filter((slug) => !all.includes(slug));
  if (unknown.length > 0) {
    console.error(`visual: no such page in dist/: ${unknown.join(', ')}`);
    process.exit(2);
  }

  prepareReference();
  checkApproved();
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  const [legacyServer, portServer] = await Promise.all([serve(REFERENCE, approved), serve(DIST)]);
  const browser = await chromium.launch();
  const results: Result[] = [];
  const keep = args.includes('--keep');
  const withStates = args.includes('--all') || args.includes('--states');

  /** Captures both sites and compares; a failure is captured once more, since a long run can catch a page before it settled. */
  async function check(
    label: string,
    path: string,
    viewport: (typeof VIEWPORTS)[number],
    act?: (page: Page) => Promise<void>,
  ): Promise<void> {
    const shot = (server: Server): Promise<Shot[]> =>
      capture(browser, `http://127.0.0.1:${port(server)}/${path}`, viewport.width, viewport.height, act);
    let [before, after] = await Promise.all([shot(legacyServer), shot(portServer)]);
    let result = compare(label, viewport.name, before, after, keep);
    if (!result.ok) {
      [before, after] = await Promise.all([shot(legacyServer), shot(portServer)]);
      result = compare(label, viewport.name, before, after, keep);
      result.detail += ' (after a retry)';
    }
    results.push(result);
    console.log(`${result.ok ? 'ok  ' : 'FAIL'} ${label} [${viewport.name}] ${result.detail}`);
  }

  try {
    for (const slug of slugs) {
      const path = slug === 'index' ? '' : slug;
      for (const viewport of VIEWPORTS) await check(slug, path, viewport);
    }
    if (withStates) {
      for (const state of STATES) {
        const viewport = VIEWPORTS.find((v) => v.name === state.viewport);
        if (!viewport) continue;
        await check(
          `${state.slug}#${state.name}`,
          state.slug === 'index' ? '' : state.slug,
          viewport,
          state.act,
        );
      }
    }
  } finally {
    await browser.close();
    legacyServer.close();
    portServer.close();
  }

  const failed = results.filter((result) => !result.ok);
  if (failed.length > 0) {
    console.error(
      `\nVisual check FAILED for ${failed.length} of ${results.length} comparison(s). Images: .visual/out/`,
    );
    process.exit(1);
  }
  console.log(`\nVisual check passed: ${results.length} comparison(s).`);
}

await main();
