/**
 * Small text helpers that avoid regular expressions with super-linear backtracking
 * (for example /\/+$/ or /^-+|-+$/g on long input).
 */

/** `s` without any `ch` at its start and end (or only at its end with `end`). One character only. */
export function trimChar(s: string, ch: string, where: "both" | "end" = "both"): string {
  let a = 0;
  let b = s.length;
  if (where === "both") while (a < b && s[a] === ch) a++;
  while (b > a && s[b - 1] === ch) b--;
  return s.slice(a, b);
}
