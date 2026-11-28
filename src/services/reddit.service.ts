/**
 * Reddit API service
 * Handles fetching posts from Reddit, filtering, and rate limiting
 */

import axios from "axios";
import { RedditPost, RedditConfig, Result, BotError } from "../types";
import { logger } from "../utils/logger";
import { RedditOAuth2Manager } from "../utils/oauth";

const REDDIT_API_BASE = "https://oauth.reddit.com";
const REQUEST_TIMEOUT_MS = 30000;
const RETRY_STATUS_CODES = [502, 503, 504, 522];
const MAX_RETRY_ATTEMPTS = 3;

/**
 * Subset of the fields Reddit returns for a submission (kind "t3")
 */
interface RedditSubmissionData {
  id: string;
  title: string;
  author: string;
  url: string;
  selftext?: string;
  permalink: string;
  thumbnail?: string;
  link_flair_text?: string | null;
  ups: number;
  num_comments: number;
  created_utc: number;
  subreddit: string;
}

/**
 * Reddit listing response shape
 */
interface RedditListing {
  data: {
    children: Array<{ kind: string; data: RedditSubmissionData }>;
  };
}

/**
 * Service class for interacting with the Reddit API
 * Calls Reddit's OAuth API directly with axios
 */
export class RedditService {
  private config: RedditConfig;
  private oauthManager: RedditOAuth2Manager;
  private lastRequestTime = 0;
  private readonly rateLimitDelay = 2000; // 2 seconds between requests

  /**
   * Initialise Reddit service with configuration
   *
   * @param config - Reddit API configuration
   */
  constructor(config: RedditConfig) {
    this.config = config;
    this.oauthManager = new RedditOAuth2Manager(config);

    logger.info("Reddit service initialised", {
      subreddit: config.subreddit,
      postLimit: config.postLimit,
      userAgent: config.userAgent,
    });
  }

  /**
   * Fetch new posts from the configured subreddit
   *
   * @param limit - Maximum number of posts to fetch (defaults to config value)
   * @returns Promise resolving to Result with array of RedditPost objects
   */
  async fetchNewPosts(limit?: number): Promise<Result<RedditPost[]>> {
    try {
      // Get valid OAuth2 access token
      const tokenResult = await this.oauthManager.getValidAccessToken();
      if (!tokenResult.success) {
        return {
          success: false,
          error: tokenResult.error,
        };
      }

      const postLimit = limit ?? this.config.postLimit;

      logger.debug("Fetching posts from Reddit", {
        subreddit: this.config.subreddit,
        limit: postLimit,
      });

      const submissions = await this.getNewSubmissions(
        tokenResult.data,
        postLimit,
      );

      const posts: RedditPost[] = submissions.map((submission) =>
        this.convertToRedditPost(submission),
      );

      logger.info("Successfully fetched Reddit posts", {
        subreddit: this.config.subreddit,
        postCount: posts.length,
      });

      return {
        success: true,
        data: posts,
      };
    } catch (error) {
      const botError: BotError = {
        message: `Failed to fetch posts from r/${this.config.subreddit}`,
        code: "REDDIT_FETCH_ERROR",
        originalError:
          error instanceof Error ? error : new Error(String(error)),
        context: {
          subreddit: this.config.subreddit,
          limit: limit ?? this.config.postLimit,
        },
      };

      logger.error("Failed to fetch Reddit posts", {
        error: botError.message,
        subreddit: this.config.subreddit,
        originalError: botError.originalError?.message,
      });

      return {
        success: false,
        error: botError,
      };
    }
  }

  /**
   * Filter posts based on keywords and flair
   *
   * @param posts - Array of Reddit posts to filter
   * @param keywords - Optional array of keywords to search for in title/content
   * @param flairs - Optional array of flairs to filter by
   * @returns Filtered array of posts
   */
  filterPosts(
    posts: RedditPost[],
    keywords?: string[],
    flairs?: string[],
  ): RedditPost[] {
    let filteredPosts = [...posts];

    if (keywords && keywords.length > 0) {
      const lowerKeywords = keywords.map((k) => k.toLowerCase());

      filteredPosts = filteredPosts.filter((post) => {
        const titleLower = post.title.toLowerCase();
        const contentLower = post.selftext.toLowerCase();

        return lowerKeywords.some(
          (keyword) =>
            titleLower.includes(keyword) || contentLower.includes(keyword),
        );
      });

      logger.debug("Filtered posts by keywords", {
        keywords,
        originalCount: posts.length,
        filteredCount: filteredPosts.length,
      });
    }

    if (flairs && flairs.length > 0) {
      filteredPosts = filteredPosts.filter(
        (post) => post.link_flair_text && flairs.includes(post.link_flair_text),
      );

      logger.debug("Filtered posts by flair", {
        flairs,
        originalCount: posts.length,
        filteredCount: filteredPosts.length,
      });
    }

    return filteredPosts;
  }

  /**
   * Fetch the newest submissions from the configured subreddit.
   * Every attempt is spaced by the rate limiter. Retries transient gateway
   * errors (502/503/504/522) up to 3 attempts, and on a 401 refreshes the
   * access token and retries once.
   *
   * @param accessToken - Valid OAuth2 access token
   * @param limit - Maximum number of submissions to fetch
   * @returns Array of raw submission data
   */
  private async getNewSubmissions(
    accessToken: string,
    limit: number,
  ): Promise<RedditSubmissionData[]> {
    const url = `${REDDIT_API_BASE}/r/${encodeURIComponent(this.config.subreddit)}/new`;
    let token = accessToken;
    let tokenRefreshed = false;

    for (let attempt = 1; ; attempt++) {
      await this.enforceRateLimit();

      try {
        const response = await axios.get<RedditListing>(url, {
          params: { limit, raw_json: 1 },
          headers: {
            Authorization: `Bearer ${token}`,
            "User-Agent": this.config.userAgent,
          },
          timeout: REQUEST_TIMEOUT_MS,
          maxRedirects: 0,
        });

        return response.data.data.children
          .filter((child) => child.kind === "t3")
          .map((child) => child.data);
      } catch (error) {
        const status = axios.isAxiosError(error)
          ? error.response?.status
          : undefined;

        // Access token rejected early (revoked or clock skew): refresh once
        if (status === 401 && !tokenRefreshed) {
          tokenRefreshed = true;
          logger.warn("Reddit rejected the access token, refreshing");
          const refreshed = await this.oauthManager.forceRefreshAccessToken();
          if (!refreshed.success) {
            throw error;
          }
          token = refreshed.data;
          continue;
        }

        // Reddit redirects to search for a subreddit that does not exist,
        // and returns 404 for a banned one
        if (
          status === 404 ||
          (status !== undefined && status >= 300 && status < 400)
        ) {
          throw new Error(
            `Subreddit r/${this.config.subreddit} was not found or is banned (HTTP ${status})`,
          );
        }

        const retryable =
          status !== undefined && RETRY_STATUS_CODES.includes(status);

        if (!retryable || attempt >= MAX_RETRY_ATTEMPTS) {
          throw error;
        }

        const delay = this.rateLimitDelay * attempt;
        logger.warn("Reddit request failed, retrying", {
          status,
          attempt,
          delay,
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  /**
   * Convert Reddit submission data to our RedditPost interface
   *
   * @param submission - Raw submission data from the Reddit API
   * @returns RedditPost object
   */
  private convertToRedditPost(submission: RedditSubmissionData): RedditPost {
    return {
      id: submission.id,
      title: submission.title,
      author: submission.author,
      // Crossposts can have a relative url such as "/r/other/comments/..."
      url:
        submission.url.startsWith("/") && !submission.url.startsWith("//")
          ? `https://reddit.com${submission.url}`
          : submission.url,
      selftext: submission.selftext || "",
      permalink: `https://reddit.com${submission.permalink}`,
      thumbnail: submission.thumbnail || "",
      link_flair_text: submission.link_flair_text || null,
      ups: submission.ups,
      num_comments: submission.num_comments,
      created_utc: submission.created_utc,
      subreddit: submission.subreddit,
    };
  }

  /**
   * Enforce rate limiting to avoid hitting Reddit API limits
   * Reddit allows 60 requests per minute for script applications
   */
  private async enforceRateLimit(): Promise<void> {
    const now = Date.now();
    const timeSinceLastRequest = now - this.lastRequestTime;

    if (timeSinceLastRequest < this.rateLimitDelay) {
      const waitTime = this.rateLimitDelay - timeSinceLastRequest;
      logger.debug("Rate limiting: waiting before request", { waitTime });

      await new Promise((resolve) => setTimeout(resolve, waitTime));
    }

    this.lastRequestTime = Date.now();
  }

  /**
   * Test the Reddit connection and authentication
   *
   * @returns Promise resolving to Result indicating success or failure
   */
  async testConnection(): Promise<Result<boolean>> {
    try {
      logger.info("Testing Reddit connection");

      // Get valid access token
      const tokenResult = await this.oauthManager.getValidAccessToken();
      if (!tokenResult.success) {
        return {
          success: false,
          error: tokenResult.error,
        };
      }

      await this.getNewSubmissions(tokenResult.data, 1);

      logger.info("Reddit connection test successful", {
        subreddit: this.config.subreddit,
      });

      return {
        success: true,
        data: true,
      };
    } catch (error) {
      const botError: BotError = {
        message: "Failed to connect to Reddit API",
        code: "REDDIT_CONNECTION_ERROR",
        originalError:
          error instanceof Error ? error : new Error(String(error)),
        context: {
          subreddit: this.config.subreddit,
        },
      };

      logger.error("Reddit connection test failed", {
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
   * Get the configured subreddit name
   *
   * @returns Subreddit name
   */
  getSubreddit(): string {
    return this.config.subreddit;
  }

  /**
   * Get the configured post limit
   *
   * @returns Post limit number
   */
  getPostLimit(): number {
    return this.config.postLimit;
  }
}
