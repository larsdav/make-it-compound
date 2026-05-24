/**
 * Compare two semver-style "x.y.z" strings. Mirrors the server-side
 * compareVersion in app/api/mobile/version/route.ts so client + server
 * agree on what "blocked" means.
 *
 *   compareVersion("1.2.0", "1.2.0")  ===  0
 *   compareVersion("1.2.0", "1.2.1")  === -1
 *   compareVersion("1.2.1", "1.2.0")  ===  1
 *   compareVersion("2",     "1.5")    ===  1   (missing parts = 0)
 */
export function compareVersion(a: string, b: string): -1 | 0 | 1 {
  const pa = a.split(".").map((s) => Number(s) || 0);
  const pb = b.split(".").map((s) => Number(s) || 0);
  for (let i = 0; i < 3; i++) {
    const av = pa[i] ?? 0;
    const bv = pb[i] ?? 0;
    if (av < bv) return -1;
    if (av > bv) return 1;
  }
  return 0;
}
