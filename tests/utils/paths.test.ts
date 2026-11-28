/**
 * Unit tests for data file path validation
 */

import path from "path";
import { resolveDataFilePath } from "../../src/utils/paths";

describe("resolveDataFilePath", () => {
  const base = "/app";

  it("resolves relative paths against the base directory", () => {
    expect(resolveDataFilePath("data/posted-ids.json", base)).toBe(
      "/app/data/posted-ids.json",
    );
  });

  it("accepts absolute paths inside the base directory", () => {
    expect(resolveDataFilePath("/app/data/posted-ids.json", base)).toBe(
      "/app/data/posted-ids.json",
    );
  });

  it("accepts file names that start with two dots", () => {
    expect(resolveDataFilePath("..data.json", base)).toBe("/app/..data.json");
  });

  describe("default base directory", () => {
    const originalDataDir = process.env.DATA_DIR;

    afterEach(() => {
      if (originalDataDir === undefined) {
        delete process.env.DATA_DIR;
      } else {
        process.env.DATA_DIR = originalDataDir;
      }
    });

    it("uses the working directory when DATA_DIR is not set", () => {
      delete process.env.DATA_DIR;
      expect(resolveDataFilePath("data/x.json")).toBe(
        path.join(process.cwd(), "data", "x.json"),
      );
    });

    it("uses DATA_DIR when set", () => {
      process.env.DATA_DIR = "/srv/bot";
      expect(resolveDataFilePath("data/x.json")).toBe("/srv/bot/data/x.json");
      expect(resolveDataFilePath("/srv/bot/posted.json")).toBe(
        "/srv/bot/posted.json",
      );
      expect(() => resolveDataFilePath("/app/data/x.json")).toThrow(
        /outside the allowed directory/,
      );
    });
  });

  it.each([
    "/etc/passwd.json",
    "../outside.json",
    "data/../../outside.json",
    "/application/data.json",
  ])("rejects %s as outside the base directory", (filePath) => {
    expect(() => resolveDataFilePath(filePath, base)).toThrow(
      /outside the allowed directory/,
    );
  });

  it("rejects the base directory itself", () => {
    expect(() => resolveDataFilePath(".", base)).toThrow(
      /outside the allowed directory/,
    );
  });

  it("rejects files that are not .json", () => {
    expect(() => resolveDataFilePath("data/tokens.txt", base)).toThrow(
      /must be a \.json file/,
    );
  });

  it("rejects paths containing a null byte", () => {
    expect(() => resolveDataFilePath("data/x.json\0.txt", base)).toThrow(
      /null byte/,
    );
  });
});
