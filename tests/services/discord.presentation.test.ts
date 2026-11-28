/**
 * Tests for how DiscordService presents each kind of Reddit post in
 * "normal" message format, in a forum channel with threads and tags
 */

import { jest } from "@jest/globals";
import axios from "axios";
import type {
  DiscordConfig,
  DiscordWebhookPayload,
  RedditPost,
} from "../../src/types";
import { DiscordService } from "../../src/services/discord.service";
import { createMockRedditPost, type MockAxios } from "../setup";

jest.mock("axios", () => {
  const { createMockAxios } =
    jest.requireActual<typeof import("../setup")>("../setup");
  return createMockAxios();
});
const mockAxios = axios as unknown as MockAxios;

jest.mock("../../src/utils/logger", () => ({
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const PERMALINK = "https://reddit.com/r/tasmania/comments/abc/a_post/";

const TAGS = { Question: "111", Image: "222", Video: "333" };

const forumConfig: DiscordConfig = {
  webhookUrl: "https://discord.com/api/webhooks/1/token",
  messageFormat: "normal",
  defaultUsername: "Reddut",
  enableThreading: true,
  isForumChannel: true,
  threadPrefix: "🍎",
  tagMapping: TAGS,
};

/**
 * Build a post with plain defaults: a text post with no flair
 */
const post = (overrides: Partial<RedditPost> = {}): RedditPost =>
  createMockRedditPost({
    title: "Farmstaying in Tas",
    author: "some_user",
    selftext: "",
    url: "https://www.reddit.com/r/tasmania/comments/abc/a_post/",
    permalink: PERMALINK,
    thumbnail: "self",
    link_flair_text: null,
    is_self: true,
    ...overrides,
  });

/**
 * Send a post and return the webhook payload that was posted
 */
const send = async (
  redditPost: RedditPost,
  config: DiscordConfig = forumConfig,
): Promise<DiscordWebhookPayload> => {
  const service = new DiscordService(config);
  const result = await service.sendRedditPost(redditPost);
  expect(result).toBeSuccessResult();
  return mockAxios.post.mock.calls[0][1] as DiscordWebhookPayload;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAxios.post.mockResolvedValue({ status: 204 });
});

describe("text posts", () => {
  it("show the text and author line, with no fake external link or preview", async () => {
    const payload = await send(post({ selftext: "Just to preface, I'm…" }));

    expect(payload.content).toBe(
      `Just to preface, I'm…\n\n👤 u/some\\_user · [View on Reddit](<${PERMALINK}>)`,
    );
    expect(payload.content).not.toContain("External link");
    expect(payload.embeds).toBeUndefined();
  });

  it("do not repeat the title, votes or subreddit when the thread name shows the title", async () => {
    const payload = await send(post({ selftext: "Body" }));

    expect(payload.thread_name).toBe("🍎Farmstaying in Tas");
    expect(payload.content).not.toContain("Farmstaying in Tas");
    expect(payload.content).not.toMatch(/upvotes|💬|📍/);
  });

  it("cut long text at a word boundary", async () => {
    const payload = await send(post({ selftext: "word ".repeat(400) }));
    const body = payload.content!.split("\n\n")[0];

    expect(body.length).toBeLessThanOrEqual(800);
    expect(body).toMatch(/word…$/);
  });
});

describe("deleted posts", () => {
  it("show neither the [deleted] placeholder text nor the author", async () => {
    const payload = await send(
      post({ author: "[deleted]", selftext: "[deleted]" }),
    );
    expect(payload.content).toBe(`[View on Reddit](<${PERMALINK}>)`);
  });

  it("hide [removed] text but keep a real author", async () => {
    const payload = await send(post({ selftext: "[removed]" }));
    expect(payload.content).toBe(
      `👤 u/some\\_user · [View on Reddit](<${PERMALINK}>)`,
    );
  });
});

describe("flair", () => {
  it("is shown only as a forum tag when the flair is mapped", async () => {
    const payload = await send(
      post({ title: "Coming down to tas", link_flair_text: "Question" }),
    );

    expect(payload.applied_tags).toEqual(["111"]);
    expect(payload.thread_name).toBe("🍎Coming down to tas");
    expect(payload.content).not.toContain("Question");
  });

  it("goes in the thread name once when it has no mapped tag", async () => {
    const payload = await send(post({ link_flair_text: "Meta" }));

    expect(payload.applied_tags).toBeUndefined();
    expect(payload.thread_name).toBe("🍎[Meta] Farmstaying in Tas");
    expect(payload.content).not.toContain("Meta");
  });
});

describe("thread names", () => {
  const longTitle =
    "Coming down to tas with the family for about a week during christmas time, are there any must-do activites for people visiting for the first time?";

  it("use up to 100 characters and cut at a word boundary", async () => {
    const payload = await send(post({ title: longTitle }));

    expect(payload.thread_name!.length).toBeLessThanOrEqual(100);
    expect(payload.thread_name).toBe(
      "🍎Coming down to tas with the family for about a week during christmas time, are there any must-do…",
    );
  });

  it("are capped at 100 even if configured higher", async () => {
    const payload = await send(post({ title: longTitle }), {
      ...forumConfig,
      threadNameMaxLength: 150,
    });
    expect(payload.thread_name!.length).toBeLessThanOrEqual(100);
  });

  it("repeat the full title in the message when they had to be cut", async () => {
    const payload = await send(post({ title: longTitle }));
    expect(payload.content!.startsWith(`**${longTitle}**`)).toBe(true);
  });
});

describe("image posts", () => {
  it("show the image as an embed, not as a raw URL", async () => {
    const image = "https://i.redd.it/ci2eubfkqj3i1.png";
    const payload = await send(
      post({ is_self: false, url: image, post_hint: "image" }),
    );

    expect(payload.embeds).toEqual([{ url: PERMALINK, image: { url: image } }]);
    expect(payload.content).not.toContain(image);
  });

  it("get the Image tag when they have no flair", async () => {
    const payload = await send(
      post({ is_self: false, url: "https://i.redd.it/x.png" }),
    );
    expect(payload.applied_tags).toEqual(["222"]);
  });

  it("keep their flair's tag instead of the Image tag", async () => {
    const payload = await send(
      post({
        is_self: false,
        url: "https://i.redd.it/x.png",
        link_flair_text: "Question",
      }),
    );
    expect(payload.applied_tags).toEqual(["111"]);
  });
});

describe("gallery posts", () => {
  const images = Array.from(
    { length: 6 },
    (_, i) => `https://preview.redd.it/img${i}.jpeg?width=1440`,
  );

  it("show the first 4 images as one grid and say how many more there are", async () => {
    const payload = await send(
      post({
        is_self: false,
        url: "https://www.reddit.com/gallery/abc",
        gallery_images: images,
      }),
    );

    expect(payload.embeds).toHaveLength(4);
    for (const [i, embed] of payload.embeds!.entries()) {
      // Discord merges embeds that share a url into one grid
      expect(embed).toEqual({ url: PERMALINK, image: { url: images[i] } });
    }
    expect(payload.content).toContain("🖼️ +2 more images on Reddit");
    expect(payload.applied_tags).toEqual(["222"]);
  });

  it("do not mention more images when all are shown", async () => {
    const payload = await send(
      post({ is_self: false, gallery_images: images.slice(0, 3) }),
    );
    expect(payload.embeds).toHaveLength(3);
    expect(payload.content).not.toContain("more image");
  });
});

describe("video posts", () => {
  it("link YouTube so Discord shows its player, and get the Video tag", async () => {
    const url = "https://www.youtube.com/watch?v=9AjIsHSTddM";
    const payload = await send(post({ is_self: false, url }));

    expect(payload.content).toContain(`▶️ [YouTube](${url})`);
    expect(payload.content).not.toContain("External link");
    expect(payload.embeds).toBeUndefined();
    expect(payload.applied_tags).toEqual(["333"]);
  });

  it("show a thumbnail and a Reddit link for Reddit-hosted video", async () => {
    const thumb = "https://external-preview.redd.it/thumb.jpeg?s=1";
    const payload = await send(
      post({
        is_self: false,
        is_video: true,
        url: "https://v.redd.it/xyz",
        preview_image: thumb,
      }),
    );

    expect(payload.content).toContain(
      `▶️ [Watch the video on Reddit](<${PERMALINK}>)`,
    );
    expect(payload.embeds).toEqual([{ url: PERMALINK, image: { url: thumb } }]);
    expect(payload.applied_tags).toEqual(["333"]);
  });
});

describe("link posts", () => {
  it("link the site by name so Discord shows its preview", async () => {
    const url = "https://www.abc.net.au/news/2026-11-28/stadium/123";
    const payload = await send(post({ is_self: false, url }));

    expect(payload.content).toContain(`🔗 [abc.net.au](${url})`);
    expect(payload.applied_tags).toBeUndefined();
  });
});

describe("crossposts", () => {
  it("say where they came from instead of showing a broken link", async () => {
    const original = "https://reddit.com/r/UTAS/comments/1y77zrm/original/";
    const payload = await send(
      post({
        is_self: true,
        url: "https://www.reddit.com/r/UTAS/comments/1y77zrm/original/",
        crosspost_parent: { subreddit: "UTAS", permalink: original },
      }),
    );

    expect(payload.content).toContain(
      `🔁 Crossposted from [r/UTAS](<${original}>)`,
    );
    expect(payload.content).not.toContain("External link");
    expect(payload.embeds).toBeUndefined();
  });
});

describe("NSFW and spoiler posts", () => {
  it("hide images and text behind spoilers and send no embeds", async () => {
    const image = "https://i.redd.it/x.png";
    const payload = await send(
      post({
        is_self: false,
        url: image,
        over_18: true,
        selftext: "Some text",
      }),
    );

    expect(payload.embeds).toBeUndefined();
    expect(payload.content).toContain("||Some text||");
    expect(payload.content).toContain("⚠️ NSFW");
    expect(payload.content).toContain(`||${image}||`);
  });

  it("do not unfurl link previews", async () => {
    const url = "https://example.com/article";
    const payload = await send(post({ is_self: false, url, spoiler: true }));

    expect(payload.content).toContain("⚠️ Spoiler");
    expect(payload.content).toContain(`🔗 [example.com](<${url}>)`);
  });
});

describe("without forum threads", () => {
  it("put the flair and title in the message, escaping markdown", async () => {
    const payload = await send(
      post({ title: "Best *secret* spot_in Tas", link_flair_text: "Question" }),
      { ...forumConfig, enableThreading: false, isForumChannel: false },
    );

    expect(payload.thread_name).toBeUndefined();
    expect(payload.applied_tags).toBeUndefined();
    expect(
      payload.content!.startsWith(
        "**[Question]** **Best \\*secret\\* spot\\_in Tas**",
      ),
    ).toBe(true);
  });
});
