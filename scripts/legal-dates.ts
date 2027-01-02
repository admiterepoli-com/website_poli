/**
 * Keeps "Ultima actualizare" on the legal pages equal to the day their text last changed.
 * Runs before every build: locally it records today for a changed page, in CI it fails instead.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { load } from 'cheerio';
import { FIXED_TERM_ACCESS_ENDS } from '../functions/src/fixed-term-plans.ts';
import { toIsoDay } from '../src/lib/format-date.ts';
import { squash } from './seo-snapshot.ts';

export interface LegalUpdate {
  updated: string;
  textHash: string;
}

const DATA_FILE = resolve('src/data/legal-updates.json');

/** Each legal page with the values it prints from code, which its source text does not show. */
const PRINTED_VALUES: Record<string, string[]> = {
  'politica-confidentialitate': [],
  'termeni-si-conditii': Object.values(FIXED_TERM_ACCESS_ENDS).map(toIsoDay),
};

export function hashLegalText(source: string, printedValues: string[]): string {
  const markup = source.replace(/^---\n[\s\S]*?\n---\n/, '');
  const text = [squash(load(markup).text()), ...printedValues].join('\n');
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

export function stampChanged(
  recorded: Record<string, LegalUpdate>,
  hashes: Record<string, string>,
  today: string,
): { updates: Record<string, LegalUpdate>; changed: string[] } {
  const changed = Object.keys(hashes).filter((page) => recorded[page]?.textHash !== hashes[page]);
  const stamped = changed.map((page) => [page, { updated: today, textHash: hashes[page] }]);
  return { updates: { ...recorded, ...Object.fromEntries(stamped) }, changed };
}

function main(): void {
  const recorded = JSON.parse(readFileSync(DATA_FILE, 'utf8')) as Record<string, LegalUpdate>;
  const hashes = Object.fromEntries(
    Object.entries(PRINTED_VALUES).map(([page, values]) => [
      page,
      hashLegalText(readFileSync(resolve(`src/pages/${page}.astro`), 'utf8'), values),
    ]),
  );
  const { updates, changed } = stampChanged(recorded, hashes, toIsoDay(new Date()));
  if (changed.length === 0) return;

  if (process.env['CI']) {
    console.error(
      `legal-dates: the text of ${changed.join(', ')} changed but its date did not. ` +
        'Run "npm run build" locally and commit src/data/legal-updates.json.',
    );
    process.exit(1);
  }
  writeFileSync(DATA_FILE, `${JSON.stringify(updates, null, 2)}\n`);
  console.log(`legal-dates: new "Ultima actualizare" for ${changed.join(', ')}. Commit ${DATA_FILE}.`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
