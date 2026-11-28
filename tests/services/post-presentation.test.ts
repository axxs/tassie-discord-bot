/**
 * Unit tests for post classification and text helpers
 */

import {
  classifyPost,
  isDirectImageUrl,
  singleLine,
  truncateAtWord,
} from "../../src/services/post-presentation";
import { createMockRedditPost } from "../setup";

const permalink = "https://reddit.com/r/tasmania/comments/abc/a_post/";

describe("classifyPost", () => {
  it("treats self posts as text, even though their url differs from the permalink", () => {
    const result = classifyPost(
      createMockRedditPost({
        is_self: true,
        url: "https://www.reddit.com/r/tasmania/comments/abc/a_post/",
        permalink,
      }),
    );
    expect(result.kind).toBe("text");
    expect(result.linkUrl).toBeUndefined();
  });

  it("treats a Reddit url as text when is_self is missing (older data)", () => {
    const result = classifyPost(
      createMockRedditPost({
        url: "https://www.reddit.com/r/tasmania/comments/abc/a_post/",
        permalink,
      }),
    );
    expect(result.kind).toBe("text");
  });

  it("shows galleries as up to 4 images and counts the rest", () => {
    const images = Array.from(
      { length: 6 },
      (_, i) => `https://preview.redd.it/img${i}.jpeg?width=100`,
    );
    const result = classifyPost(
      createMockRedditPost({
        url: "https://www.reddit.com/gallery/abc",
        gallery_images: images,
      }),
    );
    expect(result.kind).toBe("gallery");
    expect(result.images).toEqual(images.slice(0, 4));
    expect(result.totalImages).toBe(6);
  });

  it("treats a one-image gallery as an image", () => {
    const result = classifyPost(
      createMockRedditPost({
        gallery_images: ["https://preview.redd.it/only.jpeg"],
      }),
    );
    expect(result.kind).toBe("image");
    expect(result.images).toEqual(["https://preview.redd.it/only.jpeg"]);
  });

  it("detects direct image posts", () => {
    const result = classifyPost(
      createMockRedditPost({
        url: "https://i.redd.it/ci2eubfkqj3i1.png",
        post_hint: "image",
      }),
    );
    expect(result.kind).toBe("image");
    expect(result.images).toEqual(["https://i.redd.it/ci2eubfkqj3i1.png"]);
  });

  it("uses the preview as the thumbnail for Reddit-hosted video", () => {
    const result = classifyPost(
      createMockRedditPost({
        url: "https://v.redd.it/xyz",
        is_video: true,
        preview_image: "https://external-preview.redd.it/thumb.jpeg?s=1",
      }),
    );
    expect(result.kind).toBe("reddit-video");
    expect(result.images).toEqual([
      "https://external-preview.redd.it/thumb.jpeg?s=1",
    ]);
  });

  it.each([
    ["https://www.youtube.com/watch?v=9AjIsHSTddM", "YouTube"],
    ["https://youtu.be/9AjIsHSTddM", "YouTube"],
    ["https://vimeo.com/123", "Vimeo"],
  ])("labels %s as an external video from %s", (url, label) => {
    const result = classifyPost(createMockRedditPost({ url }));
    expect(result.kind).toBe("external-video");
    expect(result.linkUrl).toBe(url);
    expect(result.linkLabel).toBe(label);
  });

  it("labels other links with their domain", () => {
    const url = "https://www.abc.net.au/news/2026-11-28/stadium/123";
    const result = classifyPost(createMockRedditPost({ url }));
    expect(result.kind).toBe("link");
    expect(result.linkUrl).toBe(url);
    expect(result.linkLabel).toBe("abc.net.au");
  });

  it("treats a crosspost of a text post as text", () => {
    const result = classifyPost(
      createMockRedditPost({
        url: "https://www.reddit.com/r/UTAS/comments/1y77zrm/original/",
        crosspost_parent: {
          subreddit: "UTAS",
          permalink: "https://reddit.com/r/UTAS/comments/1y77zrm/original/",
        },
      }),
    );
    expect(result.kind).toBe("text");
    expect(result.linkUrl).toBeUndefined();
  });

  it.each([
    [{ over_18: true }, true],
    [{ spoiler: true }, true],
    [{}, false],
  ])("marks %o as sensitive: %s", (flags, expected) => {
    expect(classifyPost(createMockRedditPost(flags)).sensitive).toBe(expected);
  });
});

describe("truncateAtWord", () => {
  it("returns text that fits unchanged", () => {
    expect(truncateAtWord("short title", 20)).toBe("short title");
  });

  it("cuts at a word boundary and adds an ellipsis", () => {
    expect(
      truncateAtWord("Macquarie Point stadium to proceed even without", 30),
    ).toBe("Macquarie Point stadium to…");
  });

  it("drops trailing punctuation before the ellipsis", () => {
    expect(truncateAtWord("One two three, four five six", 16)).toBe(
      "One two three…",
    );
  });

  it("cuts mid-word when there is no reasonable space", () => {
    expect(truncateAtWord("A".repeat(50), 10)).toBe(`${"A".repeat(9)}…`);
  });

  it("never exceeds the maximum length", () => {
    const text = "word ".repeat(100);
    for (const max of [10, 37, 80, 100]) {
      expect(truncateAtWord(text, max).length).toBeLessThanOrEqual(max);
    }
  });
});

describe("singleLine", () => {
  it("collapses newlines and repeated spaces", () => {
    expect(singleLine("  a\n\nb   c ")).toBe("a b c");
  });
});

describe("isDirectImageUrl", () => {
  it.each([
    ["https://i.redd.it/abc.png", true],
    ["https://preview.redd.it/abc.jpeg?width=100", true],
    ["https://example.com/photo.JPG", true],
    ["http://example.com/photo.jpg", false],
    ["https://www.reddit.com/gallery/abc", false],
    ["not a url", false],
  ])("%s → %s", (url, expected) => {
    expect(isDirectImageUrl(url)).toBe(expected);
  });
});
