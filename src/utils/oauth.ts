/**
 * OAuth2 token management utilities for Reddit API
 * Handles token refresh, storage, and validation
 */

import axios from "axios";
import { promises as fs } from "fs";
import { dirname, join } from "path";
import { Result, BotError, RedditConfig } from "../types";
import { logger } from "./logger";
import { resolveDataFilePath } from "./paths";

/**
 * OAuth2 token response from Reddit API
 */
interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
  refresh_token?: string; // Only present for authorization_code grant with duration=permanent
}

/**
 * Stored OAuth2 token data
 */
interface StoredTokenData {
  refreshToken: string;
  accessToken: string;
  expiresAt: number;
  scope: string;
}

/**
 * Reddit refresh tokens start with the numeric account ID and a hyphen,
 * for example "123456789012-AbCdEf...".
 */
const REFRESH_TOKEN_PATTERN = /^\d{5,}-[A-Za-z0-9_-]+$/;

/**
 * Guess whether a REDDIT_REFRESH_TOKEN value is a one-time authorization
 * code rather than a refresh token. Values shaped like a refresh token are
 * never treated as codes, even though they contain a hyphen.
 *
 * @param token - Value of REDDIT_REFRESH_TOKEN
 * @returns true if the value should be exchanged as an authorization code
 */
export function isLikelyAuthorizationCode(token: string): boolean {
  if (REFRESH_TOKEN_PATTERN.test(token)) {
    return false;
  }

  // Authorization codes are about 30 characters and may contain - or _
  return token.includes("-") || (token.includes("_") && token.length < 50);
}

/**
 * Build Reddit's OAuth2 authorization URL (permanent access, read scope)
 *
 * @param clientId - Reddit app client ID
 * @param redirectUri - Callback URL registered with the Reddit app
 * @param state - Random state the callback must check (see oauth-state.ts)
 * @returns URL to send the operator to
 */
export function buildAuthorizationUrl(
  clientId: string,
  redirectUri: string,
  state: string,
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    duration: "permanent",
    scope: "read",
    state,
  });

  return `https://www.reddit.com/api/v1/authorize?${params.toString()}`;
}

/**
 * OAuth2 token manager for Reddit API
 * Handles token refresh and persistent storage
 */
export class RedditOAuth2Manager {
  private config: RedditConfig;
  private tokenFilePath: string;

  /**
   * @param config - Reddit API configuration
   * @param tokenFilePath - Token file path (defaults to data/reddit-tokens.json)
   * @param baseDir - Directory the token file must live under (defaults to DATA_DIR, else the working directory)
   * @throws Error if tokenFilePath is outside baseDir or is not a .json file
   */
  constructor(config: RedditConfig, tokenFilePath?: string, baseDir?: string) {
    this.config = config;
    this.tokenFilePath = resolveDataFilePath(
      tokenFilePath || join("data", "reddit-tokens.json"),
      baseDir,
    );
  }

  /**
   * Get a valid access token, refreshing if necessary
   */
  async getValidAccessToken(): Promise<Result<string>> {
    try {
      const tokenData = await this.loadTokenData();

      if (!tokenData.success) {
        return {
          success: false,
          error: {
            message:
              "No stored tokens found. Please run OAuth2 setup first or set REDDIT_REFRESH_TOKEN environment variable.",
            code: "OAUTH_NO_TOKENS",
            context: { tokenFilePath: this.tokenFilePath },
          },
        };
      }

      const now = Date.now();
      const expiryBuffer = 5 * 60 * 1000; // 5 minutes buffer

      if (tokenData.data.expiresAt > now + expiryBuffer) {
        return {
          success: true,
          data: tokenData.data.accessToken,
        };
      }

      logger.info("Access token expired, refreshing...");
      return await this.refreshAccessToken(tokenData.data.refreshToken);
    } catch (error) {
      const botError: BotError = {
        message: "Failed to get valid access token",
        code: "OAUTH_TOKEN_ERROR",
        originalError:
          error instanceof Error ? error : new Error(String(error)),
        context: { tokenFilePath: this.tokenFilePath },
      };

      logger.error("OAuth2 token error", {
        error: botError.message,
        originalError: botError.originalError?.message,
      });

      return {
        success: false,
        error: botError,
      };
    }
  }

  /**
   * Refresh the access token now, even if the stored one has not expired.
   * Used when Reddit rejects the current access token (HTTP 401).
   */
  async forceRefreshAccessToken(): Promise<Result<string>> {
    const tokenData = await this.loadTokenData();
    if (!tokenData.success) {
      return { success: false, error: tokenData.error };
    }

    logger.info("Forcing OAuth2 access token refresh");
    return await this.refreshAccessToken(tokenData.data.refreshToken);
  }

  /**
   * Refresh the access token using the refresh token
   */
  async refreshAccessToken(refreshToken: string): Promise<Result<string>> {
    try {
      const authHeader = Buffer.from(
        `${this.config.clientId}:${this.config.clientSecret}`,
      ).toString("base64");

      // Log what we're sending (with sensitive parts masked)
      logger.debug("Attempting OAuth2 token refresh", {
        clientId: this.config.clientId.substring(0, 8) + "...",
        refreshTokenLength: refreshToken.length,
        refreshTokenPreview: refreshToken.substring(0, 10) + "...",
        userAgent: this.config.userAgent,
      });

      const response = await axios.post<TokenResponse>(
        "https://www.reddit.com/api/v1/access_token",
        new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        }),
        {
          headers: {
            Authorization: `Basic ${authHeader}`,
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": this.config.userAgent,
          },
          timeout: 10000,
        },
      );

      const tokenData: StoredTokenData = {
        refreshToken: refreshToken, // Keep the same refresh token
        accessToken: response.data.access_token,
        expiresAt: Date.now() + response.data.expires_in * 1000,
        scope: response.data.scope,
      };

      await this.saveTokenData(tokenData);

      logger.info("Successfully refreshed OAuth2 access token", {
        expiresIn: response.data.expires_in,
        scope: response.data.scope,
      });

      return {
        success: true,
        data: response.data.access_token,
      };
    } catch (error) {
      let errorDetails = "";
      if (axios.isAxiosError(error) && error.response) {
        errorDetails = `Status: ${error.response.status}, Data: ${JSON.stringify(error.response.data)}`;
        logger.error("Reddit API error details", {
          status: error.response.status,
          data: error.response.data,
          headers: error.response.headers,
        });
      }

      const botError: BotError = {
        message: `Failed to refresh OAuth2 access token. ${errorDetails}`,
        code: "OAUTH_REFRESH_ERROR",
        originalError:
          error instanceof Error ? error : new Error(String(error)),
        context: {
          clientId: this.config.clientId.substring(0, 8) + "...",
        },
      };

      logger.error("Failed to refresh OAuth2 token", {
        error: botError.message,
        originalError: botError.originalError?.message,
      });

      return {
        success: false,
        error: botError,
      };
    }
  }

  /**
   * Exchange authorization code for access and refresh tokens
   */
  async exchangeCodeForTokens(
    authCode: string,
  ): Promise<Result<StoredTokenData>> {
    try {
      const authHeader = Buffer.from(
        `${this.config.clientId}:${this.config.clientSecret}`,
      ).toString("base64");

      const response = await axios.post<TokenResponse>(
        "https://www.reddit.com/api/v1/access_token",
        new URLSearchParams({
          grant_type: "authorization_code",
          code: authCode,
          redirect_uri: this.config.redirectUri,
        }),
        {
          headers: {
            Authorization: `Basic ${authHeader}`,
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": this.config.userAgent,
          },
          timeout: 10000,
        },
      );

      if (!response.data.refresh_token) {
        throw new Error(
          "No refresh token received from Reddit. Ensure 'duration=permanent' is set in authorization URL.",
        );
      }

      const tokenData: StoredTokenData = {
        refreshToken: response.data.refresh_token,
        accessToken: response.data.access_token,
        expiresAt: Date.now() + response.data.expires_in * 1000,
        scope: response.data.scope,
      };

      await this.saveTokenData(tokenData);

      logger.info("Successfully exchanged authorization code for tokens", {
        expiresIn: response.data.expires_in,
        scope: response.data.scope,
      });

      return {
        success: true,
        data: tokenData,
      };
    } catch (error) {
      const botError: BotError = {
        message: "Failed to exchange authorization code for tokens",
        code: "OAUTH_CODE_EXCHANGE_ERROR",
        originalError:
          error instanceof Error ? error : new Error(String(error)),
        context: {
          redirectUri: this.config.redirectUri,
          clientId: this.config.clientId.substring(0, 8) + "...",
        },
      };

      logger.error("Failed to exchange authorization code", {
        error: botError.message,
        originalError: botError.originalError?.message,
      });

      return {
        success: false,
        error: botError,
      };
    }
  }

  /**
   * Get the OAuth2 authorization URL
   *
   * @param state - Random state the callback must check (see oauth-state.ts)
   */
  getAuthorizationUrl(state: string): string {
    return buildAuthorizationUrl(
      this.config.clientId,
      this.config.redirectUri,
      state,
    );
  }

  /**
   * Load token data from file or environment variable
   */
  private async loadTokenData(): Promise<Result<StoredTokenData>> {
    // First check if we have tokens saved in file (from previous successful exchange)
    try {
      const data = await fs.readFile(this.tokenFilePath, "utf-8");
      const tokenData = JSON.parse(data) as StoredTokenData;
      logger.info("Loaded existing OAuth2 tokens from file");
      return {
        success: true,
        data: tokenData,
      };
    } catch (fileError) {
      // File doesn't exist or is unreadable, continue to check env var
      logger.debug("No stored tokens found in file, checking environment");
    }

    // Try to load from environment variable (for production)
    const envRefreshToken = process.env.REDDIT_REFRESH_TOKEN;
    if (envRefreshToken) {
      logger.info("Loading Reddit tokens from environment variable");

      const looksLikeAuthCode = isLikelyAuthorizationCode(envRefreshToken);

      if (looksLikeAuthCode) {
        logger.info(
          "Token appears to be an authorization code, attempting exchange",
        );
        const exchangeResult =
          await this.exchangeCodeForTokens(envRefreshToken);

        if (exchangeResult.success) {
          logger.info(
            "Successfully exchanged authorization code for refresh token",
          );
          // Clear the environment variable hint after successful exchange
          logger.info(
            "IMPORTANT: Authorization code has been exchanged. You should now update REDDIT_REFRESH_TOKEN " +
              "with the refresh token to avoid repeated exchange attempts.",
          );
          return {
            success: true,
            data: exchangeResult.data,
          };
        }

        // Exchange failed - this might be an expired authorization code
        logger.error(
          "Failed to exchange authorization code. Code may be expired or already used. " +
            "Please generate a new authorization code.",
        );
        return {
          success: false,
          error: {
            message:
              "Authorization code exchange failed. Please generate a new authorization code.",
            code: "OAUTH_CODE_EXPIRED",
            context: { tokenFilePath: this.tokenFilePath },
          },
        };
      } else {
        // Treat as refresh token
        logger.info(
          "Token appears to be a refresh token, will use for token refresh",
        );
        return {
          success: true,
          data: {
            refreshToken: envRefreshToken,
            accessToken: "", // Will be refreshed
            expiresAt: 0, // Force refresh
            scope: "read",
          },
        };
      }
    }

    // No tokens found anywhere
    return {
      success: false,
      error: {
        message:
          "No stored tokens found. Please run OAuth2 setup first or set REDDIT_REFRESH_TOKEN environment variable.",
        code: "OAUTH_NO_TOKENS",
        context: { tokenFilePath: this.tokenFilePath },
      },
    };
  }

  /**
   * Save token data to file
   */
  private async saveTokenData(tokenData: StoredTokenData): Promise<void> {
    const dir = dirname(this.tokenFilePath);
    // Only applies to folders created here; existing folders keep their mode
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });

    // The file holds the refresh token, so only the owner may read it.
    // mode only applies when the file is created, so chmod existing files too.
    await fs.writeFile(this.tokenFilePath, JSON.stringify(tokenData, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
    await fs.chmod(this.tokenFilePath, 0o600);

    logger.debug("Saved OAuth2 token data", {
      tokenFilePath: this.tokenFilePath,
      expiresAt: new Date(tokenData.expiresAt).toISOString(),
    });
  }

  /**
   * Clear stored tokens (for testing or reset)
   */
  async clearTokens(): Promise<void> {
    try {
      await fs.unlink(this.tokenFilePath);
      logger.info("Cleared stored OAuth2 tokens");
    } catch (error) {
      // File doesn't exist, that's fine
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
}
