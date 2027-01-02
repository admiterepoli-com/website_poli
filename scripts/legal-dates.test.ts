import { describe, expect, it } from 'vitest';
import { hashLegalText, stampChanged } from './legal-dates.ts';

const page = (text: string, frontmatter = ''): string => `---\n${frontmatter}\n---\n<p>${text}</p>\n`;

describe('hashLegalText', () => {
  const original = hashLegalText(page('Acces un an.'), ['2027-04-05']);

  it('ignores code and spacing', () => {
    expect(hashLegalText(page('Acces   un\n an.', 'const a = 1;'), ['2027-04-05'])).toBe(original);
  });

  it('changes with the text and with the values printed from code', () => {
    expect(hashLegalText(page('Acces doi ani.'), ['2027-04-05'])).not.toBe(original);
    expect(hashLegalText(page('Acces un an.'), ['2028-04-05'])).not.toBe(original);
  });
});

describe('stampChanged', () => {
  const recorded = {
    terms: { updated: '2026-04-04', textHash: 'a' },
    privacy: { updated: '2026-04-04', textHash: 'b' },
  };

  it('dates only the page whose text changed', () => {
    expect(stampChanged(recorded, { terms: 'a', privacy: 'c' }, '2027-01-02')).toEqual({
      updates: { terms: recorded.terms, privacy: { updated: '2027-01-02', textHash: 'c' } },
      changed: ['privacy'],
    });
  });

  it('keeps every date when nothing changed', () => {
    expect(stampChanged(recorded, { terms: 'a', privacy: 'b' }, '2027-01-02')).toEqual({
      updates: recorded,
      changed: [],
    });
  });
});
