/**
 * Discord webhook service using axios
 * Handles sending Reddit posts as Discord embeds with rate limiting and retry logic
 */

import axios, { AxiosInstance, AxiosResponse } from "axios";
import {
  RedditPost,
  DiscordConfig,
  DiscordWebhookPayload,
  DiscordEmbed,
  Result,
  BotError,
} from "../types";
import { logger } from "../utils/logger";
import {
  classifyPost,
  DISCORD_THREAD_NAME_LIMIT,
  PostPresentation,
  singleLine,
  truncateAtWord,
} from "./post-presentation";

/** Longest post text shown in a normal message (Discord allows 2000 in total) */
const NORMAL_MESSAGE_TEXT_LIMIT = 800;

/** Longest post text shown in an embed description */
const EMBED_TEXT_LIMIT = 500;

/** Shortest title space kept in a thread name after the prefix and flair */
const MIN_THREAD_TITLE_LENGTH = 20;

/**
 * Discord colors for embed borders (hex to decimal conversion)
 */
const DISCORD_COLORS = {
  DEFAULT: 0x5865f2, // Discord blurple
  NEWS: 0x00d4aa, // Teal for news
  DISCUSSION: 0xfee75c, // Yellow for discussion
  QUESTION: 0xff6b6b, // Red for questions
  MEME: 0x9b59b6, // Purple for memes
  ANNOUNCEMENT: 0x27ae60, // Green for announcements
} as const;

/**
 * Service class for sending messages to Discord via webhooks
 * Handles embed formatting, rate limiting, and retry logic
 */
export class DiscordService {
  private client: AxiosInstance;
  private config: DiscordConfig;
  private lastRequestTime = 0;
  private readonly rateLimitDelay = 1000; // 1 second between requests
  private readonly maxRetries = 3;
  private readonly baseRetryDelay = 1000; // Base delay for exponential backoff

  /**
   * Initialise Discord service with configuration
   *
   * @param config - Discord webhook configuration
   */
  constructor(config: DiscordConfig) {
    this.config = config;

    this.client = axios.create({
      timeout: 10000, // 10 second timeout
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "TassieRedditBot/1.0.0",
      },
    });

    this.client.interceptors.request.use((config) => {
      logger.debug("Discord webhook request", {
        url: config.url,
        method: config.method,
      });
      return config;
    });

    this.client.interceptors.response.use(
      (response) => {
        logger.debug("Discord webhook response", {
          status: response.status,
          statusText: response.statusText,
        });
        return response;
      },
      (error) => {
        logger.error("Discord webhook error", {
          status: error.response?.status,
          statusText: error.response?.statusText,
          message: error.message,
          responseData: error.response?.data,
          requestData: error.config?.data,
        });
        return Promise.reject(error);
      },
    );

    logger.info("Discord service initialised", {
      webhookUrl: this.maskWebhookUrl(config.webhookUrl),
      defaultUsername: config.defaultUsername,
    });
  }

  /**
   * Send a Reddit post to Discord (embed or normal message format)
   *
   * @param post - Reddit post to send
   * @returns Promise resolving to Result indicating success or failure
   */
  async sendRedditPost(post: RedditPost): Promise<Result<boolean>> {
    try {
      await this.enforceRateLimit();

      const messageFormat = this.config.messageFormat || "embed";
      const presentation = classifyPost(post);
      const threaded = Boolean(
        this.config.enableThreading && this.config.isForumChannel,
      );

      const { tags: appliedTags, flairTagged } = threaded
        ? this.getDiscordTags(post, presentation)
        : { tags: [], flairTagged: false };
      const thread = threaded
        ? this.generateThreadName(post, flairTagged)
        : undefined;

      let payload: DiscordWebhookPayload;

      if (messageFormat === "normal") {
        payload = this.formatRedditPostAsNormalMessage(post, presentation, {
          threaded,
          threadNameTruncated: thread?.truncated ?? false,
        });
      } else {
        const embed = this.formatRedditPostAsEmbed(post, presentation);
        payload = {
          username: this.config.defaultUsername || "Reddit Bot",
          avatar_url: this.config.defaultAvatarUrl,
          embeds: [embed],
        };
      }

      if (thread) {
        payload.thread_name = thread.name;

        if (appliedTags.length > 0) {
          payload.applied_tags = appliedTags;
        }

        logger.debug("Creating Discord thread for Reddit post", {
          postId: post.id,
          threadName: payload.thread_name,
          appliedTags: payload.applied_tags,
          messageFormat,
        });
      }

      const result = await this.sendWithRetry(payload);

      if (result.success) {
        logger.info("Successfully sent Reddit post to Discord", {
          postId: post.id,
          title: post.title,
          author: post.author,
          subreddit: post.subreddit,
          messageFormat,
        });
      }

      return result;
    } catch (error) {
      const botError: BotError = {
        message: `Failed to send Reddit post to Discord`,
        code: "DISCORD_SEND_ERROR",
        originalError:
          error instanceof Error ? error : new Error(String(error)),
        context: {
          postId: post.id,
          postTitle: post.title,
          webhookUrl: this.maskWebhookUrl(this.config.webhookUrl),
          messageFormat: this.config.messageFormat || "embed",
        },
      };

      logger.error("Failed to send Reddit post to Discord", {
        error: botError.message,
        postId: post.id,
        originalError: botError.originalError?.message,
      });

      return {
        success: false,
        error: botError,
      };
    }
  }

  /**
   * Send multiple Reddit posts as Discord embeds
   *
   * @param posts - Array of Reddit posts to send
   * @returns Promise resolving to Result with success/failure counts
   */
  async sendRedditPosts(
    posts: RedditPost[],
  ): Promise<Result<{ sent: number; failed: number }>> {
    let sent = 0;
    let failed = 0;
    const errors: BotError[] = [];

    logger.info("Sending multiple Reddit posts to Discord", {
      postCount: posts.length,
    });

    for (const post of posts) {
      const result = await this.sendRedditPost(post);

      if (result.success) {
        sent++;
      } else {
        failed++;
        errors.push(result.error);
      }

      if (posts.length > 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }

    const summary = { sent, failed };

    if (failed === 0) {
      logger.info("Successfully sent all Reddit posts to Discord", summary);
      return {
        success: true,
        data: summary,
      };
    } else {
      const botError: BotError = {
        message: `Failed to send ${failed} out of ${posts.length} posts to Discord`,
        code: "DISCORD_BATCH_SEND_ERROR",
        context: {
          summary,
          errors: errors.map((e) => e.message),
        },
      };

      logger.error("Some Reddit posts failed to send to Discord", {
        error: botError.message,
        ...summary,
      });

      return {
        success: false,
        error: botError,
      };
    }
  }

  /**
   * Format a Reddit post as a normal Discord message.
   *
   * Layout: title (only when needed), post text, then a details block with
   * crosspost, link or video lines and the author with a "View on Reddit"
   * link. Images are sent as embeds that share the post URL, so Discord
   * shows up to 4 of them as a grid. NSFW and spoiler posts hide text and
   * images behind Discord spoilers and never unfurl previews.
   *
   * @param post - Reddit post to format
   * @param presentation - How the post should be presented
   * @param options - threaded: the message starts a forum thread whose name
   *   shows the title; threadNameTruncated: that name was cut short
   * @returns Discord webhook payload for normal message
   */
  private formatRedditPostAsNormalMessage(
    post: RedditPost,
    presentation: PostPresentation,
    options: { threaded: boolean; threadNameTruncated: boolean },
  ): DiscordWebhookPayload {
    const { sensitive } = presentation;
    const blocks: string[] = [];

    // The thread name already shows the title (and any flair not shown as a
    // tag), so only repeat it when not threaded or the name was cut short
    if (!options.threaded || options.threadNameTruncated) {
      const flair =
        !options.threaded && post.link_flair_text
          ? `**[${escapeMarkdown(post.link_flair_text)}]** `
          : "";
      blocks.push(`${flair}**${escapeMarkdown(singleLine(post.title))}**`);
    }

    const text = visibleText(post.selftext);
    if (text) {
      const shortened = truncateAtWord(text, NORMAL_MESSAGE_TEXT_LIMIT);
      blocks.push(sensitive ? `||${shortened}||` : shortened);
    }

    const details: string[] = [];

    if (sensitive) {
      details.push(post.over_18 ? "⚠️ NSFW" : "⚠️ Spoiler");
      // Spoilered links unfurl blurred, so images stay hidden until clicked
      for (const image of presentation.images) {
        details.push(`||${image}||`);
      }
    }

    if (post.crosspost_parent) {
      details.push(
        `🔁 Crossposted from [r/${post.crosspost_parent.subreddit}](<${post.crosspost_parent.permalink}>)`,
      );
    }

    details.push(...this.getLinkLines(post, presentation));

    const viewLink = `[View on Reddit](<${post.permalink}>)`;
    details.push(
      isRemovedPlaceholder(post.author)
        ? viewLink
        : `👤 u/${escapeMarkdown(post.author)} · ${viewLink}`,
    );
    blocks.push(details.join("\n"));

    const payload: DiscordWebhookPayload = {
      username: this.config.defaultUsername || "Reddit Bot",
      avatar_url: this.config.defaultAvatarUrl,
      content: blocks.join("\n\n"),
    };

    if (!sensitive && presentation.images.length > 0) {
      // Embeds with the same url are merged by Discord into one image grid
      payload.embeds = presentation.images.map((image) => ({
        url: post.permalink,
        image: { url: image },
      }));
    }

    return payload;
  }

  /**
   * Lines for the post's external link, video or extra gallery images
   *
   * @param post - Reddit post
   * @param presentation - How the post should be presented
   * @returns Zero or more lines of message text
   */
  private getLinkLines(
    post: RedditPost,
    presentation: PostPresentation,
  ): string[] {
    const { kind, linkUrl, linkLabel, sensitive } = presentation;
    // <url> stops Discord unfurling a preview, which sensitive posts must not show
    const target = (url: string): string => (sensitive ? `<${url}>` : url);

    switch (kind) {
      case "link":
        return linkUrl
          ? [`🔗 [${escapeMarkdown(linkLabel ?? linkUrl)}](${target(linkUrl)})`]
          : [];
      case "external-video":
        return linkUrl
          ? [`▶️ [${escapeMarkdown(linkLabel ?? "Video")}](${target(linkUrl)})`]
          : [];
      case "reddit-video":
        return [`▶️ [Watch the video on Reddit](<${post.permalink}>)`];
      case "gallery": {
        const more = presentation.totalImages - presentation.images.length;
        return more > 0
          ? [`🖼️ +${more} more ${more === 1 ? "image" : "images"} on Reddit`]
          : [];
      }
      default:
        return [];
    }
  }

  /**
   * Format a Reddit post as a Discord embed
   *
   * @param post - Reddit post to format
   * @param presentation - How the post should be presented
   * @returns Discord embed object
   */
  private formatRedditPostAsEmbed(
    post: RedditPost,
    presentation: PostPresentation,
  ): DiscordEmbed {
    const { sensitive } = presentation;
    const lines: string[] = [];

    const text = visibleText(post.selftext);
    if (text) {
      const shortened = truncateAtWord(text, EMBED_TEXT_LIMIT);
      lines.push(sensitive ? `||${shortened}||` : shortened);
    }
    if (sensitive) {
      lines.push(post.over_18 ? "⚠️ NSFW" : "⚠️ Spoiler");
    }
    if (post.crosspost_parent) {
      lines.push(
        `🔁 Crossposted from [r/${post.crosspost_parent.subreddit}](${post.crosspost_parent.permalink})`,
      );
    }
    lines.push(...this.getLinkLines(post, presentation));

    const embed: DiscordEmbed = {
      title: truncateAtWord(singleLine(post.title), 256),
      url: post.permalink,
      description: lines.join("\n\n"),
      color: this.getEmbedColor(post.link_flair_text),
      timestamp: new Date(post.created_utc * 1000).toISOString(),
      author: {
        name: `u/${post.author}`,
        url: `https://reddit.com/u/${post.author}`,
        icon_url:
          "https://www.redditstatic.com/avatars/avatar_default_02_A5A4A4.png",
      },
      footer: {
        text: `r/${post.subreddit}`,
        icon_url:
          "https://www.redditstatic.com/desktop2x/img/favicon/favicon-96x96.png",
      },
    };

    // Embed images cannot be spoilered, so sensitive posts show none
    if (!sensitive) {
      if (presentation.images.length > 0) {
        embed.image = { url: presentation.images[0] };
      } else if (this.isValidImageUrl(post.thumbnail)) {
        embed.thumbnail = { url: post.thumbnail };
      }
    }

    if (post.link_flair_text) {
      embed.fields = [
        {
          name: "Flair",
          value: post.link_flair_text,
          inline: true,
        },
      ];
    }

    return embed;
  }

  /**
   * Get embed colour based on post flair
   *
   * @param flair - Post flair text
   * @returns Discord colour integer
   */
  private getEmbedColor(flair: string | null): number {
    if (!flair) {
      return DISCORD_COLORS.DEFAULT;
    }

    const flairLower = flair.toLowerCase();

    if (flairLower.includes("news")) return DISCORD_COLORS.NEWS;
    if (flairLower.includes("discussion")) return DISCORD_COLORS.DISCUSSION;
    if (flairLower.includes("question")) return DISCORD_COLORS.QUESTION;
    if (flairLower.includes("meme")) return DISCORD_COLORS.MEME;
    if (flairLower.includes("announcement")) return DISCORD_COLORS.ANNOUNCEMENT;

    return DISCORD_COLORS.DEFAULT;
  }

  /**
   * Check if a URL is a valid image URL
   *
   * @param url - URL to check
   * @returns True if valid image URL
   */
  private isValidImageUrl(url: string): boolean {
    if (!url || url === "self" || url === "default" || url === "nsfw") {
      return false;
    }

    try {
      const parsedUrl = new URL(url);
      return parsedUrl.protocol === "https:";
    } catch {
      return false;
    }
  }

  /**
   * Send webhook payload with retry logic and exponential backoff
   *
   * @param payload - Discord webhook payload
   * @returns Promise resolving to Result indicating success or failure
   */
  private async sendWithRetry(
    payload: DiscordWebhookPayload,
  ): Promise<Result<boolean>> {
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        const response: AxiosResponse = await this.client.post(
          this.config.webhookUrl,
          payload,
        );

        // Discord webhook success codes
        if (response.status >= 200 && response.status < 300) {
          return {
            success: true,
            data: true,
          };
        }

        throw new Error(`Unexpected response status: ${response.status}`);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));

        if (axios.isAxiosError(error) && error.response?.status) {
          const status = error.response.status;
          if (status >= 400 && status < 500) {
            logger.error("Discord webhook client error - not retrying", {
              status,
              attempt,
              error: error.message,
            });
            break;
          }
        }

        if (attempt < this.maxRetries) {
          const delay = this.calculateRetryDelay(attempt);
          logger.warn("Discord webhook failed - retrying", {
            attempt,
            maxRetries: this.maxRetries,
            delay,
            error: lastError.message,
          });

          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    const botError: BotError = {
      message: "Failed to send Discord webhook after all retry attempts",
      code: "DISCORD_WEBHOOK_FAILED",
      originalError: lastError || new Error("Unknown error"),
      context: {
        maxRetries: this.maxRetries,
        webhookUrl: this.maskWebhookUrl(this.config.webhookUrl),
      },
    };

    return {
      success: false,
      error: botError,
    };
  }

  /**
   * Calculate retry delay with exponential backoff
   *
   * @param attempt - Current attempt number (1-indexed)
   * @returns Delay in milliseconds
   */
  private calculateRetryDelay(attempt: number): number {
    const exponentialDelay = this.baseRetryDelay * Math.pow(2, attempt - 1);
    const jitter = Math.random() * 1000; // Add jitter to avoid thundering herd
    return Math.min(exponentialDelay + jitter, 30000); // Cap at 30 seconds
  }

  /**
   * Enforce rate limiting to respect Discord's limits
   * Discord allows 30 requests per minute for webhooks
   */
  private async enforceRateLimit(): Promise<void> {
    const now = Date.now();
    const timeSinceLastRequest = now - this.lastRequestTime;

    if (timeSinceLastRequest < this.rateLimitDelay) {
      const waitTime = this.rateLimitDelay - timeSinceLastRequest;
      logger.debug("Rate limiting: waiting before Discord request", {
        waitTime,
      });

      await new Promise((resolve) => setTimeout(resolve, waitTime));
    }

    this.lastRequestTime = Date.now();
  }

  /**
   * Mask webhook URL for logging (hide sensitive parts)
   *
   * @param url - Full webhook URL
   * @returns Masked URL for safe logging
   */
  private maskWebhookUrl(url: string): string {
    try {
      const parsedUrl = new URL(url);
      const pathParts = parsedUrl.pathname.split("/");

      if (pathParts.length >= 5) {
        // Discord webhook URLs: /api/webhooks/{webhook.id}/{webhook.token}
        pathParts[4] = "*".repeat(10); // Mask the token
      }

      return `${parsedUrl.origin}${pathParts.join("/")}`;
    } catch {
      return "***masked***";
    }
  }

  /**
   * Test the Discord webhook connection
   *
   * @returns Promise resolving to Result indicating success or failure
   */
  async testConnection(): Promise<Result<boolean>> {
    try {
      logger.info("Testing Discord webhook connection");

      const messageFormat = this.config.messageFormat || "embed";
      let testPayload: DiscordWebhookPayload;

      if (messageFormat === "normal") {
        // Normal message format test
        const testTitle = this.config.testTitle || "🏝️ G'day Tassie!";
        const testMessage =
          this.config.testMessage ||
          "Your friendly Reddit bot is now connected and ready to share the latest happenings from r/tasmania! I'll keep you updated with interesting posts from our beautiful island community. 🦘";
        const testFooter =
          this.config.testFooter ||
          "Ready to share Tasmania's stories with you!";

        testPayload = {
          username: this.config.defaultUsername || "Reddit Bot",
          avatar_url: this.config.defaultAvatarUrl,
          content: `**${testTitle}**\n\n${testMessage}\n\n*${testFooter}*`,
        };
      } else {
        // Embed format test
        testPayload = {
          username: this.config.defaultUsername || "Reddit Bot",
          avatar_url: this.config.defaultAvatarUrl,
          embeds: [
            {
              title: this.config.testTitle || "🏝️ G'day Tassie!",
              description:
                this.config.testMessage ||
                "Your friendly Reddit bot is now connected and ready to share the latest happenings from r/tasmania! I'll keep you updated with interesting posts from our beautiful island community. 🦘",
              color: DISCORD_COLORS.ANNOUNCEMENT,
              timestamp: new Date().toISOString(),
              footer: {
                text:
                  this.config.testFooter ||
                  "Ready to share Tasmania's stories with you!",
              },
            },
          ],
        };
      }

      // Add thread_name for forum channels
      if (this.config.enableThreading && this.config.isForumChannel) {
        testPayload.thread_name = `${this.config.threadPrefix || ""}Bot Connection Test`;
        logger.debug("Adding thread_name for forum channel test", {
          threadName: testPayload.thread_name,
        });
      }

      const result = await this.sendWithRetry(testPayload);

      if (result.success) {
        logger.info("Discord webhook connection test successful");
      }

      return result;
    } catch (error) {
      const botError: BotError = {
        message: "Failed to test Discord webhook connection",
        code: "DISCORD_CONNECTION_TEST_ERROR",
        originalError:
          error instanceof Error ? error : new Error(String(error)),
        context: {
          webhookUrl: this.maskWebhookUrl(this.config.webhookUrl),
        },
      };

      logger.error("Discord webhook connection test failed", {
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
   * Generate a forum thread name from a Reddit post:
   * prefix, then "[Flair] " if the flair is not shown as a tag, then the
   * title. Titles are cut at a word boundary to fit the configured maximum,
   * which is capped at Discord's 100-character limit.
   *
   * @param post - Reddit post to generate thread name for
   * @param flairTagged - True if the flair is already shown as a forum tag
   * @returns The thread name, and whether the title had to be shortened
   * @private
   */
  private generateThreadName(
    post: RedditPost,
    flairTagged: boolean,
  ): { name: string; truncated: boolean } {
    const prefix = this.config.threadPrefix ?? "";
    const flair =
      post.link_flair_text && !flairTagged
        ? `[${singleLine(post.link_flair_text)}] `
        : "";
    const title = singleLine(post.title);

    const maxLength = Math.min(
      this.config.threadNameMaxLength || DISCORD_THREAD_NAME_LIMIT,
      DISCORD_THREAD_NAME_LIMIT,
    );
    const full = `${prefix}${flair}${title}`;
    if (full.length <= maxLength) {
      return { name: full, truncated: false };
    }

    const titleSpace = Math.max(
      maxLength - prefix.length - flair.length,
      MIN_THREAD_TITLE_LENGTH,
    );
    const name = `${prefix}${flair}${truncateAtWord(title, titleSpace)}`;
    return {
      name: name.slice(0, DISCORD_THREAD_NAME_LIMIT),
      truncated: true,
    };
  }

  /**
   * Choose the Discord forum tags for a post. A flair with a mapped tag wins.
   * Otherwise image and gallery posts get the "Image" tag and video posts
   * the "Video" tag, if those names are in the tag mapping.
   *
   * @param post - Reddit post with potential flair
   * @param presentation - How the post will be presented
   * @returns Tag IDs to apply, and whether the flair itself was mapped
   * @private
   */
  private getDiscordTags(
    post: RedditPost,
    presentation: PostPresentation,
  ): { tags: string[]; flairTagged: boolean } {
    const mapping = this.config.tagMapping;
    if (!mapping) {
      return { tags: [], flairTagged: false };
    }

    const flairText = post.link_flair_text?.trim();
    if (flairText) {
      const tagId = mapping[flairText];
      if (tagId) {
        logger.debug("Mapped Reddit flair to Discord tag", {
          postId: post.id,
          flairText,
          tagId,
        });
        return { tags: [tagId], flairTagged: true };
      }

      logger.debug("No Discord tag mapping found for Reddit flair", {
        postId: post.id,
        flairText,
        availableMappings: Object.keys(mapping),
      });
    }

    const typeTag = {
      image: "Image",
      gallery: "Image",
      "reddit-video": "Video",
      "external-video": "Video",
    }[presentation.kind as string];
    const tagId = typeTag ? findTagId(mapping, typeTag) : undefined;
    if (tagId) {
      logger.debug("Applied Discord tag from post type", {
        postId: post.id,
        kind: presentation.kind,
        tagId,
      });
      return { tags: [tagId], flairTagged: false };
    }

    return { tags: [], flairTagged: false };
  }
}

/**
 * Find a tag ID by name in the tag mapping, ignoring case
 *
 * @param mapping - Flair text to tag ID mapping
 * @param name - Tag name to look for, e.g. "Image"
 * @returns The tag ID, or undefined if the mapping has no such name
 */
function findTagId(
  mapping: Record<string, string>,
  name: string,
): string | undefined {
  const key = Object.keys(mapping).find(
    (k) => k.trim().toLowerCase() === name.toLowerCase(),
  );
  return key ? mapping[key] : undefined;
}

/**
 * True for the text Reddit shows in place of deleted or removed content
 *
 * @param text - Post text or author name
 * @returns True if the value is "[deleted]" or "[removed]"
 */
function isRemovedPlaceholder(text: string): boolean {
  return text === "[deleted]" || text === "[removed]";
}

/**
 * Post text worth showing: trimmed, and empty for deleted or removed posts
 *
 * @param selftext - Post text from Reddit
 * @returns Text to show, or "" if there is none
 */
function visibleText(selftext: string): string {
  const text = selftext.trim();
  return isRemovedPlaceholder(text) ? "" : text;
}

/**
 * Escape Discord's inline markdown characters so titles and names show as
 * typed. Line-start syntax (#, -, >) is not escaped: these values never
 * start a line.
 *
 * @param text - Text to escape
 * @returns Escaped text
 */
function escapeMarkdown(text: string): string {
  return text.replace(/([\\*_~`|[\]])/g, "\\$1");
}
