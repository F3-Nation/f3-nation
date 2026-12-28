const BASE = "http://return-path.invalid";

/**
 * True when `path` stays on the app's own origin: it starts with a single
 * `/`, and no backslash, control character or `//` prefix lets a browser
 * read it as another host.
 */
export function isSafeReturnPath(path: unknown): path is string {
  if (typeof path !== "string" || !path.startsWith("/")) return false;
  if (path.startsWith("//")) return false;
  // Browsers treat `\` as `/`, so `/\evil.example` is protocol-relative.
  if (/[\\\u0000-\u001f\u007f]/.test(path)) return false;
  return new URL(path, BASE).origin === BASE;
}
