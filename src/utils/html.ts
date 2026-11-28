/**
 * HTML helpers for the bot's small built-in web pages
 */

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Escape a value for safe use in HTML text or a quoted attribute
 *
 * @param value - Untrusted text, such as a URL query parameter
 * @returns The text with HTML special characters escaped
 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

/**
 * Response headers for static HTML pages: no scripts, styles or other
 * resources may load, and the page cannot be framed.
 */
export const HTML_PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;
