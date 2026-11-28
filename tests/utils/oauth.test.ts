/**
 * Unit tests for OAuth token classification
 */

import { isLikelyAuthorizationCode } from "../../src/utils/oauth";

jest.mock("../../src/utils/logger", () => ({
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

describe("isLikelyAuthorizationCode", () => {
  it.each(["123456789012-AbCdEfGhIjKlMnOpQrStUvWxYz", "98765-abc_DEF-ghi"])(
    "treats refresh-token-shaped value %s as a refresh token",
    (token) => {
      expect(isLikelyAuthorizationCode(token)).toBe(false);
    },
  );

  it.each([
    "WhCICNw2tIqJiA-km83HQlMj0uV8Yg",
    "abc_def_ghi_jkl",
    "12-shortprefixcode",
  ])("treats %s as an authorization code", (token) => {
    expect(isLikelyAuthorizationCode(token)).toBe(true);
  });

  it("treats plain alphanumeric values as refresh tokens", () => {
    expect(isLikelyAuthorizationCode("AbCdEf123456")).toBe(false);
  });
});
