/**
 * Remembers the initials of the signed-in user, so the next page can show the avatar before Firebase
 * restores the session. It only affects what the header shows, never what the user may access.
 * `src/scripts/nav-auth-preview.ts` reads the same key before the first paint.
 */
const NAV_HINT_KEY = 'nav_user_initials';

export function readNavHint(): string | null {
  try {
    return localStorage.getItem(NAV_HINT_KEY);
  } catch {
    return null;
  }
}

export function saveNavHint(initials: string | null): void {
  try {
    if (initials) localStorage.setItem(NAV_HINT_KEY, initials);
    else localStorage.removeItem(NAV_HINT_KEY);
  } catch (error) {
    console.warn('[Auth] Nu s-au putut salva inițialele în localStorage:', error);
  }
}
