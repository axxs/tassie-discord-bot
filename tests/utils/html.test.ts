/**
 * Unit tests for HTML helpers
 */

import { escapeHtml, HTML_PAGE_HEADERS } from "../../src/utils/html";

describe("escapeHtml", () => {
  it("escapes all HTML special characters", () => {
    expect(escapeHtml(`<script>alert("x")</script>&'`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;",
    );
  });

  it("leaves ordinary authorization codes unchanged", () => {
    expect(escapeHtml("AbC123-xyz_789")).toBe("AbC123-xyz_789");
  });

  it("escapes attribute-breaking payloads", () => {
    expect(escapeHtml(`" onmouseover="alert(1)`)).not.toContain('"');
  });
});

describe("HTML_PAGE_HEADERS", () => {
  it("blocks scripts and framing", () => {
    expect(HTML_PAGE_HEADERS["Content-Security-Policy"]).toContain(
      "default-src 'none'",
    );
    expect(HTML_PAGE_HEADERS["Content-Security-Policy"]).toContain(
      "frame-ancestors 'none'",
    );
  });
});
