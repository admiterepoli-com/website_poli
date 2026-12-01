/**
 * The site's one helper that reads a caught value for the log lines and messages the legacy code
 * printed. Firebase errors carry a string `code` (`auth/popup-closed-by-user`, `permission-denied`); a
 * non-string `code` is treated as absent. Shared by every module in `src/lib/firebase` (issue #142).
 * `functions/src/gumroad.ts` keeps its own `errorCode` with the same shape, since the functions
 * package deploys on its own and cannot import from the site.
 */

/** `code` and `message` of a caught value, as the legacy code read them from `e`. */
export function errorInfo(e: unknown): { code: string | undefined; message: unknown } {
  if (typeof e !== 'object' || e === null) return { code: undefined, message: undefined };
  return {
    code: 'code' in e && typeof e.code === 'string' ? e.code : undefined,
    message: 'message' in e ? e.message : undefined,
  };
}
