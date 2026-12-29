// Cache-Control for the public static files (scripts, styles, fonts, brand images). Shared by the Node app and the Worker.
// Only used for files that are the same for everyone: pages, /api responses and client files set their own no-store.

/** Hex characters of the sha1 content hash used in ?v=. */
export const VERSION_LENGTH = 12;
/** A year, never revalidated: safe only because the URL changes whenever the content does. */
export const IMMUTABLE = "public, max-age=31536000, immutable";
export const REVALIDATE = "no-cache";

/** Root-level scripts and styles, plus /brand images, linked from a page. */
export const VERSIONED_LINK = /(href|src)="\/([\w.-]+\.(?:css|js)|brand\/[\w.-]+\.(?:svg|png|ico))"/g;

/**
 * Long-lived only when the URL's ?v= is the hash of the bytes being sent. No version, or one from another deploy (an old
 * tab, or a page and file served by different versions mid-deploy), revalidates, so wrong content is never pinned.
 * HTML always revalidates.
 */
export function staticCacheControl(url: string, file: string, version: string | null): string {
  if (!version || file.toLowerCase().endsWith(".html")) return REVALIDATE;
  const q = url.indexOf("?");
  return q !== -1 && new URLSearchParams(url.slice(q + 1)).get("v") === version ? IMMUTABLE : REVALIDATE;
}
