/**
 * Unit tests for OAuth2 state helpers
 */

import {
  buildStateCookie,
  clearStateCookie,
  createOAuthState,
  readCookie,
  statesMatch,
} from "../../src/utils/oauth-state";

describe("createOAuthState", () => {
  it("creates long, unique, cookie-safe values", () => {
    const states = new Set(Array.from({ length: 50 }, createOAuthState));
    expect(states.size).toBe(50);
    for (const state of states) {
      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });
});

describe("statesMatch", () => {
  it.each([
    ["abc", "abc", true],
    ["abc", "abd", false],
    ["abc", "abcd", false],
    [undefined, "abc", false],
    ["abc", null, false],
    ["", "", false],
  ])("%s vs %s → %s", (expected, received, result) => {
    expect(statesMatch(expected, received)).toBe(result);
  });
});

describe("state cookie", () => {
  it("is HttpOnly, SameSite=Lax, scoped to /auth and short-lived", () => {
    const cookie = buildStateCookie("xyz", true);
    expect(cookie).toBe(
      "reddit_oauth_state=xyz; Max-Age=600; Path=/auth; HttpOnly; SameSite=Lax; Secure",
    );
  });

  it("omits Secure for http setups", () => {
    expect(buildStateCookie("xyz", false)).not.toContain("Secure");
  });

  it("is cleared with Max-Age=0", () => {
    expect(clearStateCookie(true)).toMatch(/^reddit_oauth_state=; Max-Age=0;/);
  });
});

describe("readCookie", () => {
  it("finds a cookie among others", () => {
    expect(
      readCookie("a=1; reddit_oauth_state=xyz; b=2", "reddit_oauth_state"),
    ).toBe("xyz");
  });

  it("does not match a cookie whose name only ends with the name", () => {
    expect(readCookie("evil_reddit_oauth_state=x", "reddit_oauth_state")).toBe(
      undefined,
    );
  });

  it("returns undefined without a Cookie header", () => {
    expect(readCookie(undefined, "reddit_oauth_state")).toBeUndefined();
  });
});
