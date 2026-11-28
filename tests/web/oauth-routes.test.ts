/**
 * Tests for the /auth/start and /auth/callback routes
 */

import type { IncomingMessage, ServerResponse } from "http";
import {
  handleOAuthCallback,
  handleOAuthStart,
  OAuthSettings,
} from "../../src/web/oauth-routes";

jest.mock("../../src/utils/logger", () => ({
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const settings: OAuthSettings = {
  clientId: "client123",
  redirectUri: "https://bot.example.com/auth/callback",
};

interface Captured {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/**
 * Minimal ServerResponse stand-in that records what was written
 */
const fakeResponse = (): { res: ServerResponse; out: Captured } => {
  const out: Captured = { status: 0, headers: {}, body: "" };
  const res = {
    writeHead: (status: number, headers: Record<string, string> = {}) => {
      out.status = status;
      out.headers = headers;
      return res;
    },
    end: (body?: string) => {
      out.body = body ?? "";
    },
  } as unknown as ServerResponse;
  return { res, out };
};

const fakeRequest = (url: string, cookie?: string): IncomingMessage =>
  ({
    url,
    headers: { host: "bot.example.com", ...(cookie ? { cookie } : {}) },
  }) as unknown as IncomingMessage;

/**
 * Run /auth/start and return the state it issued and its cookie
 */
const start = (): { state: string; cookie: string; location: URL } => {
  const { res, out } = fakeResponse();
  handleOAuthStart(res, settings);
  const location = new URL(out.headers.Location);
  const state = location.searchParams.get("state")!;
  const cookie = out.headers["Set-Cookie"].split(";")[0];
  return { state, cookie, location };
};

describe("/auth/start", () => {
  it("redirects to Reddit with a random state and sets a matching cookie", () => {
    const { res, out } = fakeResponse();
    handleOAuthStart(res, settings);

    expect(out.status).toBe(302);
    const location = new URL(out.headers.Location);
    expect(location.origin + location.pathname).toBe(
      "https://www.reddit.com/api/v1/authorize",
    );
    expect(location.searchParams.get("client_id")).toBe("client123");
    expect(location.searchParams.get("redirect_uri")).toBe(
      settings.redirectUri,
    );
    const state = location.searchParams.get("state")!;
    expect(state).toHaveLength(43);
    expect(out.headers["Set-Cookie"]).toContain(`reddit_oauth_state=${state};`);
    expect(out.headers["Set-Cookie"]).toContain("HttpOnly");
    expect(out.headers["Set-Cookie"]).toContain("Secure");
  });

  it("issues a different state each time", () => {
    expect(start().state).not.toBe(start().state);
  });

  it("returns 503 before the bot has loaded its Reddit settings", () => {
    const { res, out } = fakeResponse();
    handleOAuthStart(res, undefined);
    expect(out.status).toBe(503);
  });
});

describe("/auth/callback", () => {
  it("shows the code when the state matches the cookie, and clears the cookie", () => {
    const { state, cookie } = start();
    const { res, out } = fakeResponse();

    handleOAuthCallback(
      fakeRequest(`/auth/callback?code=thecode123&state=${state}`, cookie),
      res,
      settings,
    );

    expect(out.status).toBe(200);
    expect(out.body).toContain("thecode123");
    expect(out.headers["Set-Cookie"]).toMatch(
      /^reddit_oauth_state=; Max-Age=0/,
    );
  });

  it("rejects a crafted link with no state cookie and does not show the code", () => {
    const { state } = start();
    const { res, out } = fakeResponse();

    handleOAuthCallback(
      fakeRequest(`/auth/callback?code=attackercode&state=${state}`),
      res,
      settings,
    );

    expect(out.status).toBe(400);
    expect(out.body).not.toContain("attackercode");
    expect(out.body).toContain("/auth/start");
  });

  it("rejects a state that does not match the cookie", () => {
    const { cookie } = start();
    const { state: otherState } = start();
    const { res, out } = fakeResponse();

    handleOAuthCallback(
      fakeRequest(`/auth/callback?code=c&state=${otherState}`, cookie),
      res,
      settings,
    );

    expect(out.status).toBe(400);
  });

  it("rejects the old fixed state value", () => {
    const { cookie } = start();
    const { res, out } = fakeResponse();

    handleOAuthCallback(
      fakeRequest("/auth/callback?code=c&state=reddit-bot-auth", cookie),
      res,
      settings,
    );

    expect(out.status).toBe(400);
  });

  it("clears the state cookie when the operator declines on Reddit", () => {
    const { state, cookie } = start();
    const { res, out } = fakeResponse();

    handleOAuthCallback(
      fakeRequest(`/auth/callback?error=access_denied&state=${state}`, cookie),
      res,
      settings,
    );

    expect(out.status).toBe(400);
    expect(out.headers["Set-Cookie"]).toMatch(
      /^reddit_oauth_state=; Max-Age=0/,
    );
  });

  it("still escapes Reddit's error parameter", () => {
    const { res, out } = fakeResponse();

    handleOAuthCallback(
      fakeRequest("/auth/callback?error=%3Cscript%3Ex%3C%2Fscript%3E"),
      res,
      settings,
    );

    expect(out.status).toBe(400);
    expect(out.body).not.toContain("<script>");
    expect(out.body).toContain("&lt;script&gt;");
  });
});
