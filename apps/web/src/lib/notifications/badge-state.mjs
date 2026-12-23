// Decides how the installed app's icon badge may change.
// An unknown count (read failure, expired session, password change pending) must never
// clear a badge that an earlier Push or render set correctly; only a verified 0 clears it.
/**
 * @param {number | null | undefined} count
 * @param {boolean} authenticated
 * @returns {"set" | "clear" | "skip"}
 */
export function badgeAction(count, authenticated) {
  if (authenticated !== true) return "skip";
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return "skip";
  return count === 0 ? "clear" : "set";
}
