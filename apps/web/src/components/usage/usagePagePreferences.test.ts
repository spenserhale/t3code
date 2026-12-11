import { describe, expect, it } from "vite-plus/test";

import { decodeUsagePagePreferences } from "./usagePagePreferences";

describe("Usage page preferences from a central server", () => {
  it("reads a saved set and ignores keys a newer build added", () => {
    expect(
      decodeUsagePagePreferences({ metric: "cost", windowDays: 7, chartStyle: "bars" }),
    ).toEqual({ metric: "cost", windowDays: 7 });
  });

  it("keeps the metric and period when a newer build hides a provider this one lacks", () => {
    expect(
      decodeUsagePagePreferences({
        metric: "cost",
        windowDays: 7,
        hiddenProviders: ["codex", "someNewProvider"],
      }),
    ).toEqual({ metric: "cost", windowDays: 7 });
  });

  it.each([null, {}, { metric: "unknown", windowDays: 7 }])("reads nothing from %j", (value) => {
    expect(decodeUsagePagePreferences(value)).toBeNull();
  });
});
