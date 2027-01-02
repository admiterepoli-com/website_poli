/**
 * Approved differences from the legacy site, for `npm run visual` (#240).
 *
 * The port differs from the old site on purpose in the few places listed here, each decided by the
 * owner in the PR it cites. visual.ts applies them to the legacy pages while serving them, before
 * any page script runs; everything else is still compared strictly with the old site.
 *
 * Add an entry only for a change the owner approved in a merged PR, never to make a port bug pass.
 * An edit that no longer finds its target throws, so an entry cannot go stale unnoticed.
 */
import { execFileSync } from 'node:child_process';
import { load, type CheerioAPI } from 'cheerio';

/** The commit that merged #218, the last approved design change. */
const APPROVED_COMMIT = 'e3b7b48';

/** The commit of #254 with the final legal text, before its plan dates were read from code. */
const APPROVED_LEGAL_COMMIT = 'c0542e5';

/**
 * A stylesheet as it was approved. Read from APPROVED_COMMIT, not from src/, so that a later edit
 * to the file still shows up as a difference.
 */
const approvedCss = (file: string): string =>
  execFileSync('git', ['show', `${APPROVED_COMMIT}:src/styles/${file}`], { encoding: 'utf8' });

export interface ApprovedDifference {
  /** The PR(s) in which the owner approved the change. */
  pr: string;
  what: string;
  /** Legacy pages it applies to (slugs), or every page that loads the site stylesheet. */
  pages: readonly string[] | 'all';
  /** Added right after the legacy styles.css, so a page's own <style> still wins, as on the port. */
  css?: () => string;
  /** Changes the legacy markup. */
  markup?: ($: CheerioAPI) => void;
  /** Changes a legacy script, for every page that loads it: [file, exact text, replacement]. */
  script?: readonly [file: string, find: string, replace: string];
}

/** Selects elements that must exist. */
function need($: CheerioAPI, selector: string): ReturnType<CheerioAPI> {
  const found = $(selector);
  if (found.length === 0) throw new Error(`visual.approved: "${selector}" is not on the legacy page`);
  return found;
}

/** Replaces the class `from` with the classes `to` on every element that has it. */
const renameClass = ($: CheerioAPI, from: string, to: string): void => {
  need($, `.${from}`).removeClass(from).addClass(to);
};

/** #217: the title block of the main pages became <PageHeader> inside a `.page-top` container. */
function pageHeader($: CheerioAPI, header: string, subtitle: string): void {
  need($, `.${header}`).parent().addClass('page-top');
  renameClass($, header, 'page-header');
  renameClass($, subtitle, 'page-subtitle');
}

/** The legal text as approved in #254, read from git so that a later edit still shows up. */
function legalText($: CheerioAPI, page: string): void {
  const source = execFileSync('git', ['show', `${APPROVED_LEGAL_COMMIT}:src/pages/${page}.astro`], {
    encoding: 'utf8',
  });
  const approved = load(source.slice(source.indexOf('<LegalLayout')))('.legal-section');
  const legacy = need($, '.legal-section');
  legacy.first().before(approved);
  legacy.remove();
  need($, '.legal-date').text('Ultima actualizare: 2 ianuarie 2027');
}

const PHONE_GUTTER_CSS = `
  @media screen and (max-width: 768px) {
    main { padding: 0.75rem var(--page-gutter-mobile); }
    .grid-main-content > :is(.hero-comparatie, .section-card, .barem-table-wrapper) {
      margin-left: var(--page-gutter-mobile);
      margin-right: var(--page-gutter-mobile);
    }
  }
  @media (max-width: 768px) {
    .lp-body .container {
      padding-left: var(--page-gutter) !important;
      padding-right: var(--page-gutter) !important;
    }
  }`;

const CATEGORY_DOCK_CSS = `
  .lp-category-dock { overflow-x: visible; flex-wrap: wrap; }
  .lp-cat-item { box-sizing: border-box; justify-content: center; }
  @media (max-width: 768px) {
    .lp-category-dock { overflow-x: visible; flex-wrap: wrap; }
  }
  @media (max-width: 540px) {
    .lp-cat-item {
      flex: 0 0 50%;
      flex-direction: row;
      text-align: left;
      font-size: 0.75rem;
      gap: 0.4rem;
    }
  }`;

/** The last normal card of a Resurse grid; it widens over the columns left free in its row. */
const LAST_RESURSE_CARD =
  '.resurse-card:not(.resurse-card-wide):not(:has(~ .resurse-card:not(.resurse-card-wide)))';

export const APPROVED_DIFFERENCES: readonly ApprovedDifference[] = [
  {
    pr: '#216',
    what: 'the Simulation #4 card is gone from the landing page',
    pages: ['index'],
    markup: ($) => {
      need($, '#simulare-iulie-2026').remove();
    },
  },
  {
    pr: '#216',
    what: 'Simulation #4 has no end of sale: its gate offers the same buttons as Simulation #3',
    pages: 'all',
    script: ['firebase-auth.js', "'simulare-21-07': new Date('2026-07-24T10:00:00+03:00')", ''],
  },
  {
    pr: '#216',
    what: 'the barem of Simulation #4 is public: no gate',
    pages: ['barem-simulare-admiterepoli-4'],
    markup: ($) => {
      need($, 'script:contains("window.baremConfig")').remove();
      need($, '#barem-gate').remove();
      need($, '#barem-content').removeAttr('style').removeAttr('data-reveal-after');
    },
  },
  {
    pr: '#217, #218',
    what: 'larger navbar, and no gap after its last link',
    pages: 'all',
    css: () => approvedCss('14-navbar-size.css'),
  },
  {
    pr: '#217',
    what: 'shared title, spacing and card values of the main pages; defines the phone margin used below',
    pages: 'all',
    css: () => approvedCss('13-page-top.css'),
  },
  {
    pr: '#217',
    what: '16px side margin on phones',
    pages: 'all',
    css: () => PHONE_GUTTER_CSS,
  },
  {
    pr: '#217',
    what: 'the landing categories wrap onto rows instead of scrolling sideways',
    pages: ['index'],
    css: () => CATEGORY_DOCK_CSS,
  },
  {
    pr: '#217',
    what: 'Informații: shared page header',
    pages: ['informatii'],
    markup: ($) => pageHeader($, 'info-page-header', 'info-page-subtitle'),
  },
  {
    pr: '#217',
    what: 'Subiecte: shared page header and section headers',
    pages: ['subiecte'],
    markup: ($) => {
      pageHeader($, 'subiecte-page-header', 'subiecte-page-subtitle');
      need($, '.subiecte-section-title').each((_, element) => {
        const title = $(element);
        const icon = title.children('.subiecte-section-title-icon');
        const text = title.text().replace(icon.text(), '').trim();
        icon.attr('class', 'section-header-icon');
        title.attr('class', 'section-header section-header--compact').empty().append(icon);
        title.append(
          $('<div class="section-header-text">').append($('<div class="section-header-title">').text(text)),
        );
      });
    },
  },
  {
    pr: '#217',
    what: 'Resurse: shared page header and section headers, resource grid without empty cells',
    pages: ['resurse'],
    css: () => `
      @media screen and (min-width: 1200px) {
        .resurse-card-wide { grid-column: 1 / -1; }
        .resurse-grid { grid-template-columns: repeat(4, 1fr); }
        ${LAST_RESURSE_CARD}:nth-child(4n+1):not(:has(+ .resurse-card-wide)) { grid-column: span 4; }
        ${LAST_RESURSE_CARD}:nth-child(4n+1):has(+ .resurse-card-wide) { grid-column: span 2; }
        ${LAST_RESURSE_CARD}:nth-child(4n+1) + .resurse-card-wide { grid-column: span 2; }
        ${LAST_RESURSE_CARD}:nth-child(4n+2):has(+ .resurse-card-wide) + .resurse-card-wide { grid-column: span 2; }
        ${LAST_RESURSE_CARD}:nth-child(4n+2):not(:has(+ .resurse-card-wide)) { grid-column: span 3; }
        ${LAST_RESURSE_CARD}:nth-child(4n+3) { grid-column: span 2; }
      }`,
    markup: ($) => {
      pageHeader($, 'info-page-header', 'info-page-subtitle');
      need($, '.resurse-header').removeAttr('style');
      renameClass($, 'resurse-header', 'section-header');
      renameClass($, 'resurse-header-icon', 'section-header-icon');
      renameClass($, 'resurse-title', 'section-header-title');
      renameClass($, 'resurse-subtitle', 'section-header-subtitle');
    },
  },
  {
    pr: '#217',
    what: 'Simulări: shared page header, archive as its own block without the „ARHIVĂ” badge, rule icons centred on the first line',
    pages: ['simulari'],
    css: () => `
      .sim-archive { width: min(600px, 100% - 2rem); max-width: none; text-align: center; }
      .sim-rule { --sim-rule-icon-size: 32px; --sim-rule-line: 1.6em; }
      .sim-rule > :not(.sim-rule-icon) {
        margin-top: max(0px, (var(--sim-rule-icon-size) - var(--sim-rule-line)) / 2);
      }
      .sim-rule .sim-rule-icon {
        line-height: 1;
        margin-top: max(0px, (var(--sim-rule-line) - var(--sim-rule-icon-size)) / 2);
      }`,
    markup: ($) => {
      const start = need($, '.sim-start');
      start.parent().addClass('page-top').css('padding-bottom', '');
      renameClass($, 'sim-start-subtitle', 'page-subtitle');
      start.prepend(
        $('<div class="page-header">').append(need($, '.sim-start > h1, .sim-start > .page-subtitle')),
      );
      need($, '.sim-archive-badge').remove();
      start.after(need($, '.sim-archive'));
    },
  },
  {
    pr: '#217',
    what: 'Exerciții video: hero card spacing and title, cookie banner like on every other page',
    pages: ['exercitii-video'],
    markup: ($) => {
      need($, '.ev-hero').addClass('page-top');
      need($, 'head').prepend('<script src="./cookie-consent.js"></script>');
    },
  },
  {
    pr: '#217, #246, #254',
    what: 'Politica de confidențialitate: Google fonts, Stripe, stored avatar initials, new date',
    pages: ['politica-confidentialitate'],
    markup: ($) => legalText($, 'politica-confidentialitate'),
  },
  {
    pr: '#246, #254',
    what: 'Termeni și condiții: Stripe, withdrawal waiver, stored avatar initials, new date',
    pages: ['termeni-si-conditii'],
    markup: ($) => legalText($, 'termeni-si-conditii'),
  },
];

const STYLESHEET = 'link[rel="stylesheet"][href="styles.css"]';

/** The legacy page `slug` with every approved difference applied. */
export function approvedPage(slug: string, html: string): string {
  const $ = load(html);
  const link = $(STYLESHEET);
  let css = '';
  for (const difference of APPROVED_DIFFERENCES) {
    // `all` means the pages with the site stylesheet: 404 has none and is compared as it is.
    if (difference.pages === 'all' ? link.length === 0 : !difference.pages.includes(slug)) continue;
    difference.markup?.($);
    if (difference.css) css += `\n/* ${difference.pr}: ${difference.what} */\n${difference.css()}`;
  }
  if (css !== '') link.after($('<style>').text(css));
  return $.html();
}

/** The legacy script `file` with every approved difference applied. */
export function approvedScript(file: string, source: string): string {
  let result = source;
  for (const { script } of APPROVED_DIFFERENCES) {
    if (script?.[0] !== file) continue;
    const [, find, replace] = script;
    if (!result.includes(find)) throw new Error(`visual.approved: "${find}" is not in the legacy ${file}`);
    result = result.replace(find, () => replace);
  }
  return result;
}
