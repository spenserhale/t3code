import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  filterThreadsBySearch,
  matchesOlderSettled,
  matchSearchProjects,
  parseSidebarSearch,
  sidebarSearchServerQuery,
  sidebarSearchSuggestions,
} from "./sidebarSearchFilters";

const value = (text: string, quoted = false) => ({ text, quoted });
const projects = [
  { displayName: "vip-dmp" },
  { displayName: "DMP Admin" },
  { displayName: "dmp" },
  { displayName: "website" },
];
const suggest = (query: string) =>
  sidebarSearchSuggestions(query, parseSidebarSearch(query), projects);
const projectNames = (query: string) =>
  matchSearchProjects(projects, parseSidebarSearch(query))?.map((project) => project.displayName);

describe("parseSidebarSearch", () => {
  it.each([
    ["login page", { text: "login page" }],
    ["project:dmp login", { text: "login", projects: [value("dmp")] }],
    [
      "P:dmp S:done T:login",
      { projects: [value("dmp")], statuses: [value("done")], titles: [value("login")] },
    ],
    ["title:login", { titles: [value("login")] }],
    ["state:active", { statuses: [value("active")] }],
    ["status: settled fix", { text: "fix", statuses: [value("settled")] }],
    ['p:"DMP Admin" fix', { text: "fix", projects: [value("DMP Admin", true)] }],
    ['p:"DMP Ad', { projects: [value("DMP Ad")] }],
    ["p: s:done", { statuses: [value("done")] }],
    ["p:a p:b", { projects: [value("a"), value("b")] }],
    ["fix: http://x.test api:v2", { text: "fix: http://x.test api:v2" }],
    ['"p:dmp fix" now', { text: '"p:dmp fix" now' }],
  ])("reads %s", (query, expected) => {
    const { tail: _tail, ...search } = parseSidebarSearch(query);
    expect(search).toEqual({ text: "", projects: [], statuses: [], titles: [], ...expected });
  });
});

describe("matchSearchProjects", () => {
  it("matches every project like the value, and a quoted name alone", () => {
    expect(projectNames("fix")).toBeUndefined();
    expect(projectNames("p:dmp")).toEqual(["vip-dmp", "DMP Admin", "dmp"]);
    expect(projectNames('p:"dmp"')).toEqual(["dmp"]);
    expect(projectNames('p:"dmp" p:web')).toEqual(["dmp", "website"]);
    expect(projectNames("p:zzz")).toEqual([]);
  });
});

describe("sidebarSearchSuggestions", () => {
  it("offers a filter from the start of its name", () => {
    expect(suggest("fix stat")).toEqual([
      { kind: "filter", value: "status", label: "status:", query: "fix status:" },
    ]);
    expect(suggest("tit")).toEqual([
      { kind: "filter", value: "thread", label: "title:", query: "title:" },
    ]);
    expect(suggest("s")).toEqual([]);
    expect(suggest("stat ")).toEqual([]);
    expect(suggest("t:pro")).toEqual([]);
  });

  it("offers the status or projects an ordinary word names", () => {
    const labels = (query: string) => suggest(query).map((suggestion) => suggestion.label);
    expect(suggest("fix Woke")).toEqual([
      { kind: "status", value: "woke", label: "status:woke", query: "fix status:woke " },
    ]);
    expect(labels("dmp")).toEqual(["project:vip-dmp", "project:DMP Admin", "project:dmp"]);
    expect(suggest("dmp adm")[0]?.query).toBe('dmp project:"DMP Admin" ');
    expect(labels("vip-d")).toEqual(["project:vip-dmp"]);
    expect(labels("dm")).toEqual([]);
    expect(labels("site")).toEqual([]);
  });

  it("offers statuses until one is typed in full", () => {
    expect(suggest("status:")).toHaveLength(12);
    expect(suggest("s: ")).toHaveLength(12);
    expect(suggest("s:sett")).toEqual([
      { kind: "status", value: "settled", label: "settled", query: "s:settled " },
    ]);
    expect(suggest("s:setled")[0]?.value).toBe("settled");
    expect(suggest("s:settled")).toEqual([]);
  });

  it("completes a project to its quoted name", () => {
    expect(suggest("p:adm")).toEqual([
      { kind: "project", value: "DMP Admin", label: "DMP Admin", query: 'p:"DMP Admin" ' },
    ]);
    expect(suggest('fix p:"dmp a')[0]?.query).toBe('fix p:"DMP Admin" ');
    expect(suggest('p:"DMP Admin"')).toEqual([]);
  });
});

it("asks the server for titles only when thread: stands alone", () => {
  const ask = (query: string) => sidebarSearchServerQuery(parseSidebarSearch(query));
  expect(ask("t:login")).toEqual({ query: "login", titlesOnly: true });
  expect(ask("t:login p:dmp fix")).toEqual({ query: "fix", titlesOnly: false });
  expect(ask("s:done")).toEqual({ query: "", titlesOnly: false });
});

it("reads older settled threads only when nothing else can find them", () => {
  const reads = (query: string) => matchesOlderSettled(parseSidebarSearch(query));
  expect(["p:dmp", "s:settled", "s:sett p:dmp", "s:done s:settled"].map(reads)).not.toContain(
    false,
  );
  expect(["dmp", "p:dmp fix", "p:dmp t:fix", "s:done", "p:dmp s:done"].map(reads)).not.toContain(
    true,
  );
});

describe("filterThreadsBySearch", () => {
  const environmentId = EnvironmentId.make("env");
  const base = {
    environmentId,
    projectId: ProjectId.make("dmp"),
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    runtime: null,
    latestRun: null,
    connectionPhase: "connected",
    remoteWorking: false,
    section: "active",
    visitedAt: "2026-01-02T00:00:00.000Z",
  };
  const run = { status: "completed", completedAt: "2026-01-03T00:00:00.000Z" };
  const threads = [
    { ...base, title: "Fix login", runtime: { status: "running" } },
    { ...base, title: "Read result", latestRun: run, visitedAt: "2026-01-04T00:00:00.000Z" },
    { ...base, title: "Unread result", latestRun: run },
    { ...base, title: "Old login", section: "settled" },
    { ...base, title: "Later", section: "snoozed", projectId: ProjectId.make("web") },
    { ...base, title: "Question", hasPendingUserInput: true, section: "pinned" },
    { ...base, title: "Woke", wokeAt: "2026-01-03T00:00:00.000Z" },
    { ...base, title: "Seen since", wokeAt: "2026-01-01T00:00:00.000Z" },
  ] as unknown as ReadonlyArray<
    Parameters<typeof filterThreadsBySearch>[0][number] & {
      readonly section: string;
      readonly visitedAt: string;
      readonly wokeAt?: string;
    }
  >;
  const titles = (query: string, projectKeys: ReadonlySet<string> | null = null) =>
    filterThreadsBySearch(threads, parseSidebarSearch(query), {
      projectKeys,
      sectionOf: (thread) => thread.section,
      lastVisitedAtOf: (thread) => thread.visitedAt,
      wokeAtOf: (thread) => thread.wokeAt ?? null,
    }).map((thread) => thread.title);

  it.each([
    ["s:settled", ["Old login"]],
    ["s:snoozed", ["Later"]],
    ["s:pinned", ["Question"]],
    ["s:active", ["Fix login", "Read result", "Unread result", "Question", "Woke", "Seen since"]],
    ["s:working", ["Fix login"]],
    ["s:input", ["Question"]],
    ["s:done", ["Unread result"]],
    ["s:woke", ["Woke"]],
    ["s:done s:settled", ["Unread result", "Old login"]],
    ["s:nonsense", []],
    ["t:login", ["Fix login", "Old login"]],
    ["t:login s:settled", ["Old login"]],
  ])("%s", (query, expected) => {
    expect(titles(query)).toEqual(expected);
  });

  it("keeps only the matched projects' threads", () => {
    expect(titles("p:web", new Set(["env:web"]))).toEqual(["Later"]);
    expect(titles("p:none", new Set())).toEqual([]);
  });
});
