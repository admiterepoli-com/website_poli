const BUCHAREST = 'Europe/Bucharest';

/** `5 aprilie 2027`, in Bucharest time. */
export function formatLongDate(at: Date): string {
  return new Intl.DateTimeFormat('ro-RO', {
    timeZone: BUCHAREST,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(at);
}

/** `2027-04-05`, in Bucharest time. */
export function toIsoDay(at: Date): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: BUCHAREST }).format(at);
}
