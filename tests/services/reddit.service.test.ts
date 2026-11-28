/**
 * Unit tests for RedditService
 * Tests Reddit API integration, post fetching, filtering, and error handling
 */

import { jest } from "@jest/globals";
import type { RedditConfig } from "../../src/types";
import { RedditService } from "../../src/services/reddit.service";
import { createMockRedditPost } from "../setup";

// Mock axios: only axios.get is used for Reddit requests
const mockAxiosGet = jest.fn() as jest.MockedFunction<
  (url: string, config?: Record<string, unknown>) => Promise<unknown>
>;
jest.mock("axios", () => {
  const actual = jest.requireActual("axios") as typeof import("axios");
  return {
    __esModule: true,
    default: {
      get: (url: string, config?: Record<string, unknown>): Promise<unknown> =>
        mockAxiosGet(url, config),
      isAxiosError: actual.default.isAxiosError,
    },
  };
});

// Mock OAuth manager so tests never touch the token file or network
const mockGetValidAccessToken = jest.fn() as jest.MockedFunction<
  () => Promise<
    { success: true; data: string } | { success: false; error: unknown }
  >
>;
const mockForceRefreshAccessToken = jest.fn() as jest.MockedFunction<
  () => Promise<
    { success: true; data: string } | { success: false; error: unknown }
  >
>;
jest.mock("../../src/utils/oauth", () => ({
  RedditOAuth2Manager: jest.fn().mockImplementation(() => ({
    forceRefreshAccessToken: (): ReturnType<
      typeof mockForceRefreshAccessToken
    > => mockForceRefreshAccessToken(),
    getValidAccessToken: (): ReturnType<typeof mockGetValidAccessToken> =>
      mockGetValidAccessToken(),
  })),
}));

/**
 * Wrap raw submission data in a Reddit listing response
 */
const listing = (
  submissions: Record<string, unknown>[],
): { data: { data: { children: { kind: string; data: unknown }[] } } } => ({
  data: {
    data: { children: submissions.map((data) => ({ kind: "t3", data })) },
  },
});

/**
 * Build an axios-style HTTP error with the given status code
 */
const httpError = (
  status: number,
): Error & { isAxiosError: boolean; response: { status: number } } =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status },
  });

// Mock logger to prevent console output during tests
jest.mock("../../src/utils/logger", () => ({
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

describe("RedditService", () => {
  let redditService: RedditService;
  let mockRedditConfig: RedditConfig;

  beforeEach(() => {
    // Reset mocks
    jest.clearAllMocks();
    mockAxiosGet.mockReset();
    mockGetValidAccessToken.mockReset();
    mockForceRefreshAccessToken.mockReset();
    mockGetValidAccessToken.mockResolvedValue({
      success: true,
      data: "test_access_token",
    });

    // Create mock configuration
    mockRedditConfig = {
      clientId: "test_client_id",
      clientSecret: "test_client_secret",
      redirectUri: "http://localhost:8080/auth/callback",
      userAgent: "TestBot/1.0.0 by u/test",
      subreddit: "test",
      postLimit: 25,
    };

    // Create service instance
    redditService = new RedditService(mockRedditConfig);
  });

  describe("constructor", () => {
    it("should initialise with provided configuration", () => {
      expect(redditService).toBeInstanceOf(RedditService);
      expect(redditService.getSubreddit()).toBe("test");
      expect(redditService.getPostLimit()).toBe(25);
    });
  });

  describe("fetchNewPosts", () => {
    it("should successfully fetch posts from Reddit", async () => {
      // Setup mock data
      const mockSubmissions = [
        {
          id: "post1",
          title: "Test Post 1",
          author: "user1",
          url: "https://reddit.com/r/test/comments/post1",
          selftext: "Test content 1",
          permalink: "/r/test/comments/post1",
          thumbnail: "https://example.com/thumb1.jpg",
          link_flair_text: "Discussion",
          ups: 10,
          num_comments: 2,
          created_utc: 1640995200,
          subreddit: "test",
        },
        {
          id: "post2",
          title: "Test Post 2",
          author: "user2",
          url: "https://example.com/external",
          selftext: "",
          permalink: "/r/test/comments/post2",
          thumbnail: "self",
          link_flair_text: "Link",
          ups: 25,
          num_comments: 5,
          created_utc: 1640998800,
          subreddit: "test",
        },
      ];

      mockAxiosGet.mockResolvedValue(listing(mockSubmissions));

      // Execute test
      const result = await redditService.fetchNewPosts();

      // Verify results
      expect(result).toBeSuccessResult();
      expect(result.success).toBe(true);

      if (result.success) {
        expect(result.data).toHaveLength(2);
        expect(result.data[0]).toEqual({
          id: "post1",
          title: "Test Post 1",
          author: "user1",
          url: "https://reddit.com/r/test/comments/post1",
          selftext: "Test content 1",
          permalink: "https://reddit.com/r/test/comments/post1",
          thumbnail: "https://example.com/thumb1.jpg",
          link_flair_text: "Discussion",
          ups: 10,
          num_comments: 2,
          created_utc: 1640995200,
          subreddit: "test",
          is_self: false,
          is_video: false,
          over_18: false,
          spoiler: false,
          gallery_images: [],
        });
      }

      // Verify API call
      expect(mockAxiosGet).toHaveBeenCalledWith(
        "https://oauth.reddit.com/r/test/new",
        expect.objectContaining({
          params: { limit: 25, raw_json: 1 },
          headers: {
            Authorization: "Bearer test_access_token",
            "User-Agent": "TestBot/1.0.0 by u/test",
          },
          timeout: 30000,
        }),
      );
    });

    it("should respect custom post limit", async () => {
      mockAxiosGet.mockResolvedValue(listing([]));

      const result = await redditService.fetchNewPosts(10);

      expect(result).toBeSuccessResult();
      expect(mockAxiosGet).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ params: { limit: 10, raw_json: 1 } }),
      );
    });

    it("should handle Reddit API errors", async () => {
      const mockError = new Error("Reddit API Error");
      mockAxiosGet.mockRejectedValue(mockError);

      const result = await redditService.fetchNewPosts();

      expect(result).toBeErrorResult();
      expect(result.success).toBe(false);

      if (!result.success) {
        expect(result.error.message).toBe("Failed to fetch posts from r/test");
        expect(result.error.code).toBe("REDDIT_FETCH_ERROR");
        expect(result.error.originalError).toBe(mockError);
        expect(result.error.context).toEqual({
          subreddit: "test",
          limit: 25,
        });
      }
    });

    it("should ignore listing entries that are not submissions", async () => {
      mockAxiosGet.mockResolvedValue({
        data: {
          data: {
            children: [
              { kind: "t1", data: { id: "comment1" } },
              {
                kind: "t3",
                data: {
                  id: "post1",
                  title: "A post",
                  author: "user1",
                  url: "https://example.com",
                  permalink: "/r/test/comments/post1",
                  ups: 1,
                  num_comments: 0,
                  created_utc: 1640995200,
                  subreddit: "test",
                },
              },
            ],
          },
        },
      });

      const result = await redditService.fetchNewPosts();

      expect(result).toBeSuccessResult();
      if (result.success) {
        expect(result.data.map((p) => p.id)).toEqual(["post1"]);
      }
    });

    it("should retry transient gateway errors and then succeed", async () => {
      jest.useFakeTimers();
      try {
        mockAxiosGet
          .mockRejectedValueOnce(httpError(503))
          .mockResolvedValueOnce(listing([]));

        const resultPromise = redditService.fetchNewPosts();
        await jest.runAllTimersAsync();
        const result = await resultPromise;

        expect(result).toBeSuccessResult();
        expect(mockAxiosGet).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it("should give up after 3 attempts on repeated gateway errors", async () => {
      jest.useFakeTimers();
      try {
        mockAxiosGet.mockRejectedValue(httpError(502));

        const resultPromise = redditService.fetchNewPosts();
        await jest.runAllTimersAsync();
        const result = await resultPromise;

        expect(result).toBeErrorResult();
        expect(mockAxiosGet).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });

    it("should refresh the token and retry once on 401", async () => {
      mockAxiosGet
        .mockRejectedValueOnce(httpError(401))
        .mockResolvedValueOnce(listing([]));
      mockForceRefreshAccessToken.mockResolvedValue({
        success: true,
        data: "new_access_token",
      });

      jest.useFakeTimers();
      try {
        const resultPromise = redditService.fetchNewPosts();
        await jest.runAllTimersAsync();
        const result = await resultPromise;

        expect(result).toBeSuccessResult();
      } finally {
        jest.useRealTimers();
      }
      expect(mockForceRefreshAccessToken).toHaveBeenCalledTimes(1);
      expect(mockAxiosGet).toHaveBeenCalledTimes(2);
      expect(mockAxiosGet.mock.calls[1][1]).toEqual(
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer new_access_token",
          }),
        }),
      );
    });

    it("should only refresh the token once on repeated 401", async () => {
      const unauthorized = httpError(401);
      mockAxiosGet.mockRejectedValue(unauthorized);
      mockForceRefreshAccessToken.mockResolvedValue({
        success: true,
        data: "new_access_token",
      });

      jest.useFakeTimers();
      try {
        const resultPromise = redditService.fetchNewPosts();
        await jest.runAllTimersAsync();
        const result = await resultPromise;

        expect(result).toBeErrorResult();
        if (!result.success) {
          expect(result.error.originalError).toBe(unauthorized);
        }
      } finally {
        jest.useRealTimers();
      }
      expect(mockForceRefreshAccessToken).toHaveBeenCalledTimes(1);
      expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    });

    it("should report the 401 when the token refresh fails", async () => {
      const unauthorized = httpError(401);
      mockAxiosGet.mockRejectedValue(unauthorized);
      mockForceRefreshAccessToken.mockResolvedValue({
        success: false,
        error: { message: "refresh failed", code: "OAUTH_REFRESH_ERROR" },
      });

      const result = await redditService.fetchNewPosts();

      expect(result).toBeErrorResult();
      if (!result.success) {
        expect(result.error.originalError).toBe(unauthorized);
      }
      expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    });

    it.each([302, 404])(
      "should report a missing subreddit clearly on HTTP %i",
      async (status) => {
        mockAxiosGet.mockRejectedValue(httpError(status));

        const result = await redditService.fetchNewPosts();

        expect(result).toBeErrorResult();
        if (!result.success) {
          expect(result.error.originalError?.message).toBe(
            `Subreddit r/test was not found or is banned (HTTP ${status})`,
          );
        }
        expect(mockAxiosGet).toHaveBeenCalledTimes(1);
      },
    );

    it("should space consecutive Reddit requests by 2 seconds", async () => {
      mockAxiosGet.mockResolvedValue(listing([]));

      jest.useFakeTimers();
      try {
        await redditService.testConnection();
        expect(mockAxiosGet).toHaveBeenCalledTimes(1);

        const resultPromise = redditService.fetchNewPosts();
        await jest.advanceTimersByTimeAsync(1900);
        expect(mockAxiosGet).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(200);
        await resultPromise;
        expect(mockAxiosGet).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it("should not retry non-transient errors", async () => {
      mockAxiosGet.mockRejectedValue(httpError(403));

      const result = await redditService.fetchNewPosts();

      expect(result).toBeErrorResult();
      expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    });

    it("should return the OAuth error when no token is available", async () => {
      const oauthError = { message: "No tokens", code: "OAUTH_NO_TOKENS" };
      mockGetValidAccessToken.mockResolvedValue({
        success: false,
        error: oauthError,
      });

      const result = await redditService.fetchNewPosts();

      expect(result).toBeErrorResult();
      if (!result.success) {
        expect(result.error).toBe(oauthError);
      }
      expect(mockAxiosGet).not.toHaveBeenCalled();
    });

    it("should return empty array when no posts found", async () => {
      mockAxiosGet.mockResolvedValue(listing([]));

      const result = await redditService.fetchNewPosts();

      expect(result).toBeSuccessResult();
      if (result.success) {
        expect(result.data).toHaveLength(0);
      }
    });
  });

  describe("filterPosts", () => {
    let testPosts: ReturnType<typeof createMockRedditPost>[];

    beforeEach(() => {
      testPosts = [
        createMockRedditPost({
          id: "post1",
          title: "Breaking News: Important Update",
          link_flair_text: "News",
          selftext: "This is breaking news about Tasmania",
        }),
        createMockRedditPost({
          id: "post2",
          title: "Question about hiking",
          link_flair_text: "Question",
          selftext: "Where are the best hiking trails?",
        }),
        createMockRedditPost({
          id: "post3",
          title: "Meme about weather",
          link_flair_text: "Meme",
          selftext: "Funny weather meme content",
        }),
        createMockRedditPost({
          id: "post4",
          title: "Discussion on tourism",
          link_flair_text: "Discussion",
          selftext: "Let's talk about Tasmanian tourism",
        }),
      ];
    });

    it("should return all posts when no filters applied", () => {
      const result = redditService.filterPosts(testPosts);
      expect(result).toHaveLength(4);
      expect(result).toEqual(testPosts);
    });

    it("should filter posts by keywords in title", () => {
      const result = redditService.filterPosts(testPosts, ["breaking", "news"]);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("post1");
    });

    it("should filter posts by keywords in content", () => {
      const result = redditService.filterPosts(testPosts, ["hiking"]);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("post2");
    });

    it("should filter posts case-insensitively", () => {
      const result = redditService.filterPosts(testPosts, ["BREAKING"]);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("post1");
    });

    it("should filter posts by multiple keywords (OR logic)", () => {
      const result = redditService.filterPosts(testPosts, ["hiking", "meme"]);
      expect(result).toHaveLength(2);
      expect(result.map((p) => p.id)).toEqual(["post2", "post3"]);
    });

    it("should filter posts by flair", () => {
      const result = redditService.filterPosts(testPosts, undefined, [
        "Question",
      ]);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("post2");
    });

    it("should filter posts by multiple flairs", () => {
      const result = redditService.filterPosts(testPosts, undefined, [
        "News",
        "Meme",
      ]);
      expect(result).toHaveLength(2);
      expect(result.map((p) => p.id)).toEqual(["post1", "post3"]);
    });

    it("should filter posts by both keywords and flairs", () => {
      const result = redditService.filterPosts(
        testPosts,
        ["tourism"],
        ["Discussion"],
      );
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("post4");
    });

    it("should return empty array when no posts match filters", () => {
      const result = redditService.filterPosts(testPosts, ["nonexistent"]);
      expect(result).toHaveLength(0);
    });

    it("should handle empty keyword array", () => {
      const result = redditService.filterPosts(testPosts, []);
      expect(result).toHaveLength(4);
    });

    it("should handle empty flair array", () => {
      const result = redditService.filterPosts(testPosts, undefined, []);
      expect(result).toHaveLength(4);
    });

    it("should handle posts with null flair", () => {
      const postsWithNullFlair = [
        createMockRedditPost({
          id: "post1",
          title: "Post without flair",
          link_flair_text: null,
        }),
      ];

      const result = redditService.filterPosts(postsWithNullFlair, undefined, [
        "News",
      ]);
      expect(result).toHaveLength(0);
    });
  });

  describe("testConnection", () => {
    it("should successfully test Reddit connection", async () => {
      mockAxiosGet.mockResolvedValue(listing([]));

      const result = await redditService.testConnection();

      expect(result).toBeSuccessResult();
      if (result.success) {
        expect(result.data).toBe(true);
      }

      expect(mockAxiosGet).toHaveBeenCalledWith(
        "https://oauth.reddit.com/r/test/new",
        expect.objectContaining({ params: { limit: 1, raw_json: 1 } }),
      );
    });

    it("should handle connection test failures", async () => {
      const mockError = new Error("Connection failed");
      mockAxiosGet.mockRejectedValue(mockError);

      const result = await redditService.testConnection();

      expect(result).toBeErrorResult();
      if (!result.success) {
        expect(result.error.message).toBe("Failed to connect to Reddit API");
        expect(result.error.code).toBe("REDDIT_CONNECTION_ERROR");
        expect(result.error.originalError).toBe(mockError);
      }
    });
  });

  describe("getSubreddit and getPostLimit", () => {
    it("should return configured subreddit", () => {
      expect(redditService.getSubreddit()).toBe("test");
    });

    it("should return configured post limit", () => {
      expect(redditService.getPostLimit()).toBe(25);
    });
  });

  describe("error handling", () => {
    it("should handle non-Error objects in catch blocks", async () => {
      mockAxiosGet.mockRejectedValue("String error");

      const result = await redditService.fetchNewPosts();

      expect(result).toBeErrorResult();
      if (!result.success) {
        expect(result.error.originalError).toBeInstanceOf(Error);
        expect(result.error.originalError?.message).toBe("String error");
      }
    });
  });

  describe("post conversion", () => {
    it("should correctly convert a Reddit submission to RedditPost", async () => {
      const mockSubmission = {
        id: "abc123",
        title: "Test Post with Special Characters: & < > \" '",
        author: "test_user",
        url: "https://external-site.com/article",
        selftext: "This is the post content\nWith multiple lines",
        permalink: "/r/test/comments/abc123/test_post",
        thumbnail: "https://preview.redd.it/thumbnail.jpg",
        link_flair_text: "News & Updates",
        ups: 142,
        num_comments: 28,
        created_utc: 1640995200,
        subreddit: "test",
      };

      mockAxiosGet.mockResolvedValue(listing([mockSubmission]));

      const result = await redditService.fetchNewPosts();

      expect(result).toBeSuccessResult();
      if (result.success) {
        const post = result.data[0];
        expect(post).toEqual({
          id: "abc123",
          title: "Test Post with Special Characters: & < > \" '",
          author: "test_user",
          url: "https://external-site.com/article",
          selftext: "This is the post content\nWith multiple lines",
          permalink: "https://reddit.com/r/test/comments/abc123/test_post",
          thumbnail: "https://preview.redd.it/thumbnail.jpg",
          link_flair_text: "News & Updates",
          ups: 142,
          num_comments: 28,
          created_utc: 1640995200,
          subreddit: "test",
          is_self: false,
          is_video: false,
          over_18: false,
          spoiler: false,
          gallery_images: [],
        });
      }
    });

    it("should make relative crosspost URLs absolute", async () => {
      mockAxiosGet.mockResolvedValue(
        listing([
          {
            id: "xpost1",
            title: "Crossposted",
            author: "user",
            url: "/r/other/comments/abc/original_post/",
            permalink: "/r/test/comments/xpost1/crossposted/",
            ups: 1,
            num_comments: 0,
            created_utc: 1640995200,
            subreddit: "test",
          },
        ]),
      );

      const result = await redditService.fetchNewPosts();

      expect(result).toBeSuccessResult();
      if (result.success) {
        expect(result.data[0].url).toBe(
          "https://reddit.com/r/other/comments/abc/original_post/",
        );
      }
    });

    it("should read gallery images in order, skipping unfinished items", async () => {
      mockAxiosGet.mockResolvedValue(
        listing([
          {
            id: "gal1",
            title: "Government House, Hobart",
            author: "user",
            url: "https://www.reddit.com/gallery/gal1",
            permalink: "/r/test/comments/gal1/government_house/",
            ups: 1,
            num_comments: 0,
            created_utc: 1640995200,
            subreddit: "test",
            is_gallery: true,
            gallery_data: {
              items: [
                { media_id: "b" },
                { media_id: "a" },
                { media_id: "pending" },
                { media_id: "anim" },
              ],
            },
            media_metadata: {
              a: {
                status: "valid",
                e: "Image",
                s: { u: "https://preview.redd.it/a.jpeg" },
              },
              b: {
                status: "valid",
                e: "Image",
                s: { u: "https://preview.redd.it/b.jpeg" },
              },
              pending: { status: "unprocessed" },
              anim: {
                status: "valid",
                e: "AnimatedImage",
                s: { gif: "https://i.redd.it/anim.gif" },
              },
            },
          },
        ]),
      );

      const result = await redditService.fetchNewPosts();

      expect(result).toBeSuccessResult();
      if (result.success) {
        expect(result.data[0].gallery_images).toEqual([
          "https://preview.redd.it/b.jpeg",
          "https://preview.redd.it/a.jpeg",
          "https://i.redd.it/anim.gif",
        ]);
      }
    });

    it("should take a crosspost's content from the original post", async () => {
      mockAxiosGet.mockResolvedValue(
        listing([
          {
            id: "xpost1",
            title: "Is UTAS good for Marine Science?",
            author: "crossposter",
            url: "/r/UTAS/comments/orig1/is_utas_good/",
            selftext: "",
            permalink: "/r/test/comments/xpost1/is_utas_good/",
            ups: 1,
            num_comments: 0,
            created_utc: 1640995200,
            subreddit: "test",
            crosspost_parent_list: [
              {
                id: "orig1",
                title: "Is UTAS good for Marine Science?",
                author: "original_author",
                url: "https://www.reddit.com/r/UTAS/comments/orig1/is_utas_good/",
                selftext: "The original question text",
                permalink: "/r/UTAS/comments/orig1/is_utas_good/",
                ups: 10,
                num_comments: 4,
                created_utc: 1640990000,
                subreddit: "UTAS",
                is_self: true,
                over_18: true,
              },
            ],
          },
        ]),
      );

      const result = await redditService.fetchNewPosts();

      expect(result).toBeSuccessResult();
      if (result.success) {
        const post = result.data[0];
        expect(post.author).toBe("crossposter");
        expect(post.permalink).toBe(
          "https://reddit.com/r/test/comments/xpost1/is_utas_good/",
        );
        expect(post.selftext).toBe("The original question text");
        expect(post.is_self).toBe(true);
        expect(post.over_18).toBe(true);
        expect(post.crosspost_parent).toEqual({
          subreddit: "UTAS",
          permalink: "https://reddit.com/r/UTAS/comments/orig1/is_utas_good/",
        });
      }
    });

    it("should leave protocol-relative URLs unchanged", async () => {
      mockAxiosGet.mockResolvedValue(
        listing([
          {
            id: "proto1",
            title: "Protocol-relative",
            author: "user",
            url: "//i.example.com/image.jpg",
            permalink: "/r/test/comments/proto1/post/",
            ups: 1,
            num_comments: 0,
            created_utc: 1640995200,
            subreddit: "test",
          },
        ]),
      );

      const result = await redditService.fetchNewPosts();

      expect(result).toBeSuccessResult();
      if (result.success) {
        expect(result.data[0].url).toBe("//i.example.com/image.jpg");
      }
    });

    it("should handle empty or missing fields", async () => {
      const mockSubmission = {
        id: "empty123",
        title: "Post with missing fields",
        author: "user",
        url: "https://reddit.com/r/test/comments/empty123",
        selftext: "", // Empty selftext
        permalink: "/r/test/comments/empty123/post",
        thumbnail: "", // Empty thumbnail
        link_flair_text: null, // Null flair
        ups: 0,
        num_comments: 0,
        created_utc: 1640995200,
        subreddit: "test",
      };

      mockAxiosGet.mockResolvedValue(listing([mockSubmission]));

      const result = await redditService.fetchNewPosts();

      expect(result).toBeSuccessResult();
      if (result.success) {
        const post = result.data[0];
        expect(post.selftext).toBe("");
        expect(post.thumbnail).toBe("");
        expect(post.link_flair_text).toBeNull();
      }
    });
  });
});
