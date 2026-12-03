import { describe, expect, it } from "vite-plus/test";

import { oauthCallbackUrl } from "./oauthCallback.ts";

const redirectUri = "http://localhost:4567/callback";

describe("oauthCallbackUrl", () => {
  it("accepts the address a browser lands on, even without its scheme", () => {
    expect(
      oauthCallbackUrl("localhost:4567/callback?code=abc&state=s1", redirectUri, "s1").toString(),
    ).toBe("http://localhost:4567/callback?code=abc&state=s1");
  });

  it.each([
    ["another sign-in's state", "http://localhost:4567/callback?code=abc&state=s2"],
    ["another listener", "http://localhost:9999/callback?code=abc&state=s1"],
    ["no code or error", "http://localhost:4567/callback?state=s1"],
    ["both code and error", "http://localhost:4567/callback?code=a&error=b&state=s1"],
  ])("rejects %s", (_label, value) => {
    expect(() => oauthCallbackUrl(value, redirectUri, "s1")).toThrow();
  });
});
