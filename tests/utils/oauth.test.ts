/**
 * Unit tests for OAuth token classification
 */

import { promises as fs } from "fs";
import os from "os";
import path from "path";
import {
  isLikelyAuthorizationCode,
  RedditOAuth2Manager,
} from "../../src/utils/oauth";
import type { RedditConfig } from "../../src/types";

const mockAxiosPost = jest.fn() as jest.MockedFunction<
  (url: string, body: unknown, config?: unknown) => Promise<unknown>
>;
jest.mock("axios", () => {
  const actual = jest.requireActual("axios") as typeof import("axios");
  return {
    __esModule: true,
    default: {
      post: (url: string, body: unknown, config?: unknown): Promise<unknown> =>
        mockAxiosPost(url, body, config),
      isAxiosError: actual.default.isAxiosError,
    },
  };
});

jest.mock("../../src/utils/logger", () => ({
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

describe("isLikelyAuthorizationCode", () => {
  it.each(["123456789012-AbCdEfGhIjKlMnOpQrStUvWxYz", "98765-abc_DEF-ghi"])(
    "treats refresh-token-shaped value %s as a refresh token",
    (token) => {
      expect(isLikelyAuthorizationCode(token)).toBe(false);
    },
  );

  it.each([
    "WhCICNw2tIqJiA-km83HQlMj0uV8Yg",
    "abc_def_ghi_jkl",
    "12-shortprefixcode",
  ])("treats %s as an authorization code", (token) => {
    expect(isLikelyAuthorizationCode(token)).toBe(true);
  });

  it("treats plain alphanumeric values as refresh tokens", () => {
    expect(isLikelyAuthorizationCode("AbCdEf123456")).toBe(false);
  });
});

describe("RedditOAuth2Manager token storage", () => {
  const config: RedditConfig = {
    clientId: "client",
    clientSecret: "secret",
    redirectUri: "http://localhost/cb",
    userAgent: "test",
    subreddit: "test",
    postLimit: 5,
  };
  let tmpDir: string;
  let tokenPath: string;

  beforeEach(async () => {
    mockAxiosPost.mockReset();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oauth-test-"));
    tokenPath = path.join(tmpDir, "data", "reddit-tokens.json");
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("force-refreshes with the stored refresh token and saves the file as owner-only", async () => {
    // Existing token file with permissive mode and an unexpired access token
    await fs.mkdir(path.dirname(tokenPath), { recursive: true });
    await fs.writeFile(
      tokenPath,
      JSON.stringify({
        refreshToken: "123456789-stored-refresh",
        accessToken: "old-access",
        expiresAt: Date.now() + 60 * 60 * 1000,
        scope: "read",
      }),
      { mode: 0o644 },
    );
    await fs.chmod(tokenPath, 0o644);

    mockAxiosPost.mockResolvedValue({
      data: {
        access_token: "new-access",
        token_type: "bearer",
        expires_in: 86400,
        scope: "read",
      },
    });

    const manager = new RedditOAuth2Manager(config, tokenPath, tmpDir);
    const result = await manager.forceRefreshAccessToken();

    expect(result).toEqual({ success: true, data: "new-access" });
    const body = mockAxiosPost.mock.calls[0][1] as URLSearchParams;
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("123456789-stored-refresh");

    const stat = await fs.stat(tokenPath);
    expect(stat.mode & 0o777).toBe(0o600);
    const saved = JSON.parse(await fs.readFile(tokenPath, "utf-8"));
    expect(saved.accessToken).toBe("new-access");
    expect(saved.refreshToken).toBe("123456789-stored-refresh");
  });

  it("creates a new token folder as owner-only", async () => {
    mockAxiosPost.mockResolvedValue({
      data: {
        access_token: "access",
        token_type: "bearer",
        expires_in: 86400,
        scope: "read",
      },
    });

    const manager = new RedditOAuth2Manager(config, tokenPath, tmpDir);
    await manager.refreshAccessToken("123456789-refresh");

    expect((await fs.stat(path.dirname(tokenPath))).mode & 0o777).toBe(0o700);
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o600);
  });

  it("returns an error when no tokens are stored", async () => {
    const originalEnv = process.env.REDDIT_REFRESH_TOKEN;
    delete process.env.REDDIT_REFRESH_TOKEN;
    try {
      const manager = new RedditOAuth2Manager(config, tokenPath, tmpDir);
      const result = await manager.forceRefreshAccessToken();

      expect(result.success).toBe(false);
      expect(mockAxiosPost).not.toHaveBeenCalled();
    } finally {
      if (originalEnv !== undefined) {
        process.env.REDDIT_REFRESH_TOKEN = originalEnv;
      }
    }
  });
});
