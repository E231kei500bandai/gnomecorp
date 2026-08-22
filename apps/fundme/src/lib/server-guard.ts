/**
 * Lightweight server-only guard.
 *
 * The `server-only` npm package throws in ANY non-React-Server-Component
 * context, which breaks our legitimate standalone Node worker (run via tsx).
 * This guard instead trips only when a module is evaluated in a BROWSER bundle,
 * so the Next.js server and the poller worker both run, while an accidental
 * client-side import still fails fast (and keeps the DCAPI token off the wire).
 */
if (typeof window !== "undefined") {
  throw new Error("A server-only module was imported into client code.");
}

export {};
