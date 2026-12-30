import { describe, expect, it } from "@effect/vitest";

import {
  decodeIssueTrackerCredential,
  encodeIssueTrackerCredential,
} from "./IssueTrackerHostLive.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("issue tracker credential storage", () => {
  it("reads a packed Jira credential from the previous release", () => {
    const packed = bytes(
      JSON.stringify({ site: "acme", email: "me@example.test", token: "secret" }),
    );
    expect(decodeIssueTrackerCredential(packed, "jira")).toEqual({
      token: "secret",
      fields: { site: "acme", email: "me@example.test" },
    });
    expect(decodeIssueTrackerCredential(packed, "linear").fields).toEqual({});
  });

  it("keeps a key alone as the bare key, the way one was saved before trackers had fields", () => {
    const credential = { token: "lin_api_123", fields: {} };
    expect(encodeIssueTrackerCredential(credential)).toEqual(bytes("lin_api_123"));
    expect(decodeIssueTrackerCredential(bytes("lin_api_123"), "linear")).toEqual(credential);
  });
});
