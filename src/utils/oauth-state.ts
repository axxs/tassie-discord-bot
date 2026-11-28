/**
 * OAuth2 "state" handling for the Reddit authorization flow.
 *
 * The bot creates a random state when the flow starts and keeps a copy in a
 * short-lived cookie in the operator's browser. The callback only accepts a
 * code whose state matches that cookie, so a crafted callback link (for
 * example one carrying an attacker's authorization code) is rejected.
 */

import { randomBytes, timingSafeEqual } from "crypto";

/** Cookie that holds the expected state between /auth/start and the callback */
export const OAUTH_STATE_COOKIE = "reddit_oauth_state";

/** How long the operator has to approve on Reddit (Reddit codes last ~10 min) */
export const OAUTH_STATE_MAX_AGE_SECONDS = 600;

/**
 * Create a new random state value (URL- and cookie-safe)
 *
 * @returns 256 bits of randomness, base64url encoded
 */
export function createOAuthState(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Compare two state values in constant time
 *
 * @param expected - State the bot created
 * @param received - State returned by Reddit
 * @returns True if both are present and equal
 */
export function statesMatch(
  expected: string | null | undefined,
  received: string | null | undefined,
): boolean {
  if (!expected || !received) {
    return false;
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Build the Set-Cookie value that stores the state in the operator's browser.
 * HttpOnly so page scripts cannot read it; SameSite=Lax so the browser still
 * sends it when Reddit redirects back to the callback.
 *
 * @param state - State to store
 * @param secure - Add the Secure flag (use when the bot is served over https)
 * @returns Set-Cookie header value
 */
export function buildStateCookie(state: string, secure: boolean): string {
  return [
    `${OAUTH_STATE_COOKIE}=${state}`,
    `Max-Age=${OAUTH_STATE_MAX_AGE_SECONDS}`,
    "Path=/auth",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

/**
 * Build the Set-Cookie value that removes the state cookie (states are single use)
 *
 * @param secure - Add the Secure flag (must match how the cookie was set)
 * @returns Set-Cookie header value
 */
export function clearStateCookie(secure: boolean): string {
  return [
    `${OAUTH_STATE_COOKIE}=`,
    "Max-Age=0",
    "Path=/auth",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

/**
 * Read one cookie from a Cookie request header
 *
 * @param cookieHeader - Value of the Cookie header, if any
 * @param name - Cookie name
 * @returns The cookie value, or undefined if it is not present
 */
export function readCookie(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }
  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }
  return undefined;
}
