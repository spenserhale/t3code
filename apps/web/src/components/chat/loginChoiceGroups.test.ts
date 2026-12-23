import { expect, it } from "vite-plus/test";

import { groupLoginChoices } from "./loginChoiceGroups";

const login = (id: string, title: string, ...websites: string[]) => ({ id, title, websites });
const idsByHost = (origin: string, logins: Parameters<typeof groupLoginChoices>[1]) =>
  groupLoginChoices(origin, logins).map(({ host, logins: saved }) => [
    host,
    ...saved.map(({ id }) => id),
  ]);

it("puts the site's own logins first, then its parent domains', then the rest", () => {
  expect(
    idsByHost("https://login.example.com", [
      login("other", "Other", "https://elsewhere.test"),
      login("parent-b", "B", "https://www.example.com"),
      login("parent-a", "A", "example.com/sign-in"),
      login("exact", "Exact", "https://example.com", "https://login.example.com/start"),
      login("unknown", "Unknown", "not a website"),
    ]),
  ).toEqual([
    ["login.example.com", "exact"],
    ["example.com", "parent-a", "parent-b"],
    ["elsewhere.test", "other"],
    ["", "unknown"],
  ]);
});

it("never takes a lookalike for a parent domain", () => {
  expect(
    idsByHost("https://notexample.com", [
      login("lookalike", "Lookalike", "https://example.com"),
      login("exact", "Exact", "https://notexample.com"),
    ]),
  ).toEqual([
    ["notexample.com", "exact"],
    ["example.com", "lookalike"],
  ]);
});
