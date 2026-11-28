/**
 * Reddit OAuth2 routes served by the bot's web server:
 * /auth/start begins authorization and /auth/callback receives the code.
 */

import { IncomingMessage, ServerResponse } from "http";
import { escapeHtml, HTML_PAGE_HEADERS } from "../utils/html";
import { logger } from "../utils/logger";
import { buildAuthorizationUrl } from "../utils/oauth";
import {
  buildStateCookie,
  clearStateCookie,
  createOAuthState,
  OAUTH_STATE_COOKIE,
  readCookie,
  statesMatch,
} from "../utils/oauth-state";

/** Reddit app settings the OAuth2 routes need */
export interface OAuthSettings {
  clientId: string;
  redirectUri: string;
}

/**
 * True if the OAuth2 redirect URI uses https, so the state cookie can carry
 * the Secure flag
 */
function isSecure(settings: OAuthSettings | undefined): boolean {
  return settings?.redirectUri.startsWith("https://") ?? false;
}

/**
 * Start the Reddit OAuth2 authorization flow: create a random state, keep it
 * in a short-lived cookie, and redirect the operator to Reddit's approval page.
 * Open this on the same host as REDDIT_REDIRECT_URI so the cookie comes back.
 *
 * @param res - HTTP response object
 * @param settings - Reddit app settings, or undefined if not loaded yet
 */
export function handleOAuthStart(
  res: ServerResponse,
  settings: OAuthSettings | undefined,
): void {
  if (!settings) {
    res.writeHead(503, HTML_PAGE_HEADERS);
    res.end(`
      <html>
        <head><title>OAuth2 Unavailable</title></head>
        <body>
          <h1>OAuth2 Unavailable</h1>
          <p>The bot has not loaded its Reddit configuration.</p>
        </body>
      </html>
    `);
    return;
  }

  const state = createOAuthState();
  logger.info("Starting OAuth2 authorization flow");
  res.writeHead(302, {
    Location: buildAuthorizationUrl(
      settings.clientId,
      settings.redirectUri,
      state,
    ),
    "Set-Cookie": buildStateCookie(state, isSecure(settings)),
    "Cache-Control": "no-store",
  });
  res.end();
}

/**
 * Handle OAuth2 callback endpoint
 * Processes Reddit OAuth2 authorization code and exchanges it for tokens
 *
 * @param req - HTTP request object
 * @param res - HTTP response object
 * @param settings - Reddit app settings, or undefined if not loaded yet
 */
export function handleOAuthCallback(
  req: IncomingMessage,
  res: ServerResponse,
  settings: OAuthSettings | undefined,
): void {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const error = url.searchParams.get("error");

    // Handle OAuth2 errors
    if (error) {
      logger.error("OAuth2 callback error", {
        error,
        hasState: Boolean(state),
      });
      // The flow is over either way: drop the state so it cannot be reused
      res.writeHead(400, {
        ...HTML_PAGE_HEADERS,
        "Set-Cookie": clearStateCookie(isSecure(settings)),
      });
      res.end(`
        <html>
          <head><title>OAuth2 Error</title></head>
          <body>
            <h1>OAuth2 Authorization Failed</h1>
            <p>Error: ${escapeHtml(error)}</p>
            <p>Please check your Reddit app configuration and try again.</p>
          </body>
        </html>
      `);
      return;
    }

    // Validate required parameters
    if (!code) {
      logger.error("OAuth2 callback missing authorization code");
      res.writeHead(400, HTML_PAGE_HEADERS);
      res.end(`
        <html>
          <head><title>OAuth2 Error</title></head>
          <body>
            <h1>OAuth2 Authorization Failed</h1>
            <p>Missing authorization code in callback.</p>
          </body>
        </html>
      `);
      return;
    }

    // Only accept a code whose state matches the cookie set by /auth/start.
    // Without this, a crafted link could get the operator to install an
    // attacker's authorization code.
    const expectedState = readCookie(req.headers.cookie, OAUTH_STATE_COOKIE);
    if (!statesMatch(expectedState, state)) {
      logger.warn("OAuth2 callback rejected: state does not match", {
        hasStateCookie: Boolean(expectedState),
        hasState: Boolean(state),
      });
      res.writeHead(400, {
        ...HTML_PAGE_HEADERS,
        "Set-Cookie": clearStateCookie(isSecure(settings)),
      });
      res.end(`
        <html>
          <head><title>OAuth2 Error</title></head>
          <body>
            <h1>OAuth2 Authorization Failed</h1>
            <p>This authorization link is not valid or has expired.</p>
            <p>Start again at <a href="/auth/start">/auth/start</a>, in the same browser, and approve within 10 minutes.</p>
          </body>
        </html>
      `);
      return;
    }

    logger.info("Received OAuth2 callback", {
      code: code.substring(0, 10) + "...",
    });

    // For production deployment, we need to store the refresh token in environment
    // This is a one-time setup process. The state is single use: clear it.
    res.writeHead(200, {
      ...HTML_PAGE_HEADERS,
      "Set-Cookie": clearStateCookie(isSecure(settings)),
      "Cache-Control": "no-store",
    });
    res.end(`
      <html>
        <head><title>OAuth2 Success</title></head>
        <body>
          <h1>OAuth2 Authorization Successful!</h1>
          <p>Authorization code received: <code>${escapeHtml(code)}</code></p>
          <p><strong>Next Steps:</strong></p>
          <ol>
            <li>Copy the authorization code above</li>
            <li>Set the REDDIT_REFRESH_TOKEN environment variable in Coolify to this code</li>
            <li>Restart the application</li>
          </ol>
          <p><em>Note: This code will be exchanged for a refresh token on next startup.</em></p>
        </body>
      </html>
    `);

    logger.info("OAuth2 callback completed successfully", {
      codeLength: code.length,
    });
  } catch (error) {
    logger.error("OAuth2 callback handler error", {
      error: error instanceof Error ? error.message : String(error),
    });

    res.writeHead(500, HTML_PAGE_HEADERS);
    res.end(`
      <html>
        <head><title>OAuth2 Error</title></head>
        <body>
          <h1>OAuth2 Callback Error</h1>
          <p>An unexpected error occurred while processing the OAuth2 callback.</p>
          <p>Please check the application logs for more details.</p>
        </body>
      </html>
    `);
  }
}
