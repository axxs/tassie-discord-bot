/**
 * Decide how a Reddit post should be presented in Discord:
 * what kind of post it is, which images to show and which link to offer.
 * Pure functions, so they can be tested without sending anything.
 */

import { RedditPost } from "../types";

/** Discord shows at most 4 images in one embed grid */
export const MAX_GRID_IMAGES = 4;

/** Discord's limit for thread (forum post) names */
export const DISCORD_THREAD_NAME_LIMIT = 100;

export type PostKind =
  | "text"
  | "image"
  | "gallery"
  | "reddit-video"
  | "external-video"
  | "link";

export interface PostPresentation {
  kind: PostKind;
  /** Images to show (at most MAX_GRID_IMAGES) */
  images: string[];
  /** Total number of images in the post (for "+N more") */
  totalImages: number;
  /** External URL to link to (link and external-video posts) */
  linkUrl?: string;
  /** Short label for the external link, e.g. "abc.net.au" or "YouTube" */
  linkLabel?: string;
  /** True if images and text should be hidden behind a spoiler */
  sensitive: boolean;
}

const VIDEO_SITES: Record<string, string> = {
  "youtube.com": "YouTube",
  "youtu.be": "YouTube",
  "m.youtube.com": "YouTube",
  "vimeo.com": "Vimeo",
  "tiktok.com": "TikTok",
  "streamable.com": "Streamable",
};

const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".gif", ".webp"];

const IMAGE_HOSTS = ["i.redd.it", "i.imgur.com", "preview.redd.it"];

/**
 * Hostname of a URL without a leading "www.", or "" if it is not a URL
 */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * True if the URL points straight at an image file
 */
export function isDirectImageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      return false;
    }
    const pathname = parsed.pathname.toLowerCase();
    return (
      IMAGE_HOSTS.includes(parsed.hostname.toLowerCase()) ||
      IMAGE_EXTENSIONS.some((ext) => pathname.endsWith(ext))
    );
  } catch {
    return false;
  }
}

/**
 * True if the URL is a page on reddit.com (any subdomain)
 */
function isRedditPage(url: string): boolean {
  const host = hostOf(url);
  return host === "reddit.com" || host.endsWith(".reddit.com");
}

/**
 * Work out how to present a post. Order matters: a gallery or image is
 * shown as images even if Reddit also gives it a link.
 */
export function classifyPost(post: RedditPost): PostPresentation {
  const sensitive = post.over_18 === true || post.spoiler === true;
  const gallery = post.gallery_images ?? [];

  if (gallery.length > 1) {
    return {
      kind: "gallery",
      images: gallery.slice(0, MAX_GRID_IMAGES),
      totalImages: gallery.length,
      sensitive,
    };
  }

  if (gallery.length === 1) {
    return { kind: "image", images: gallery, totalImages: 1, sensitive };
  }

  if (post.is_self) {
    return { kind: "text", images: [], totalImages: 0, sensitive };
  }

  if (post.is_video) {
    const thumbnail =
      post.preview_image && isDirectImageUrl(post.preview_image)
        ? [post.preview_image]
        : [];
    return {
      kind: "reddit-video",
      images: thumbnail,
      totalImages: 0,
      sensitive,
    };
  }

  if (post.post_hint === "image" || isDirectImageUrl(post.url)) {
    return { kind: "image", images: [post.url], totalImages: 1, sensitive };
  }

  const host = hostOf(post.url);
  const videoSite = VIDEO_SITES[host];
  if (videoSite || post.post_hint === "rich:video") {
    return {
      kind: "external-video",
      images: [],
      totalImages: 0,
      linkUrl: post.url,
      linkLabel: videoSite ?? host,
      sensitive,
    };
  }

  // A Reddit page is never shown as an external link: it is the post itself
  // (text post, or older data without is_self) or, for a crosspost of a
  // text post, the original, which the crosspost line already links to
  if (isRedditPage(post.url)) {
    return { kind: "text", images: [], totalImages: 0, sensitive };
  }

  return {
    kind: "link",
    images: [],
    totalImages: 0,
    linkUrl: post.url,
    linkLabel: host || post.url,
    sensitive,
  };
}

/**
 * Shorten text to at most maxLength characters, cutting at a word boundary
 * and adding "…". Text that already fits is returned unchanged.
 */
export function truncateAtWord(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }

  const cut = text.slice(0, maxLength - 1);
  const lastSpace = cut.search(/\s\S*$/);
  // Only break at a space if it keeps most of the text
  const base = lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[\s.,;:!?-]+$/, "")}…`;
}

/**
 * Collapse whitespace and newlines into single spaces
 */
export function singleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
