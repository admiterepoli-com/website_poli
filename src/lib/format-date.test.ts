import { describe, expect, it } from 'vitest';
import { formatLongDate, toIsoDay } from './format-date';

describe('Bucharest dates', () => {
  it('writes the long Romanian date', () => {
    expect(formatLongDate(new Date('2027-04-05T23:59:59+03:00'))).toBe('5 aprilie 2027');
    expect(formatLongDate(new Date('2027-01-02'))).toBe('2 ianuarie 2027');
  });

  it('uses the Bucharest day, not the UTC one', () => {
    expect(toIsoDay(new Date('2026-12-31T22:30:00Z'))).toBe('2027-01-01');
  });
});
