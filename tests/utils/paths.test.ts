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

  it("defaults the base directory to the working directory", () => {
    expect(resolveDataFilePath("data/x.json")).toBe(
      path.join(process.cwd(), "data", "x.json"),
    );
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
