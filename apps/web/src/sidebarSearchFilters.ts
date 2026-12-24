import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadTitleMatchesQuery } from "@t3tools/client-runtime/state/thread-search";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import { foldSearchQuery, rankSearchItems, scoreSearchTerms } from "@t3tools/shared/paletteSearch";

const SIDEBAR_SEARCH_STATUSES = [
  "settled",
  "snoozed",
  "pinned",
  "active",
  "working",
  "waiting",
  "approval",
  "input",
  "failed",
  "limited",
  "done",
  "woke",
] as const;
export type SidebarSearchStatus = (typeof SIDEBAR_SEARCH_STATUSES)[number];

const FILTER_NAMES = ["project", "status", "thread"] as const;
export type SidebarSearchFilterName = (typeof FILTER_NAMES)[number];
const FILTER_WORDS: ReadonlyArray<readonly [word: string, filter: SidebarSearchFilterName]> = [
  ["project", "project"],
  ["status", "status"],
  ["thread", "thread"],
  ["title", "thread"],
];

interface FilterValue {
  readonly text: string;
  /** Closed quotes: this name, not everything like it. */
  readonly quoted: boolean;
}

export interface SidebarSearch {
  /** The words outside filters, for the title and message search. */
  readonly text: string;
  readonly projects: ReadonlyArray<FilterValue>;
  readonly statuses: ReadonlyArray<FilterValue>;
  readonly titles: ReadonlyArray<FilterValue>;
  /** What the query ends in, which is what suggestions complete. */
  readonly tail:
    | { readonly kind: "word"; readonly text: string; readonly start: number }
    | {
        readonly kind: SidebarSearchFilterName;
        readonly value: FilterValue;
        readonly start: number;
      }
    | null;
}

const NAME = "project|p|status|state|s|thread|title|t";
// A space may follow the colon, unless the next word is a filter of its own.
const FILTER = new RegExp(`(${NAME}):(?:\\s+(?!(?:${NAME}):))?("[^"]*"?|\\S*)`, "iy");
const WORD = /"[^"]*"?|\S+/y;

export function plainSidebarSearch(query: string): SidebarSearch {
  return { text: query, projects: [], statuses: [], titles: [], tail: null };
}

export function parseSidebarSearch(query: string): SidebarSearch {
  const words: string[] = [];
  const values: Record<SidebarSearchFilterName, FilterValue[]> = {
    project: [],
    status: [],
    thread: [],
  };
  let tail: SidebarSearch["tail"] = null;
  let at = 0;
  while (at < query.length) {
    if (/\s/.test(query[at]!)) {
      at += 1;
      tail = null;
      continue;
    }
    FILTER.lastIndex = at;
    const filter = FILTER.exec(query);
    if (filter === null) {
      WORD.lastIndex = at;
      const word = WORD.exec(query)![0];
      words.push(word);
      tail = { kind: "word", text: word, start: at };
      at += word.length;
      continue;
    }
    const name = FILTER_NAMES.find((full) => full[0] === filter[1]![0]!.toLowerCase())!;
    const raw = filter[2]!;
    const value = {
      text: raw.replaceAll('"', "").trim(),
      quoted: raw.length > 1 && raw.startsWith('"') && raw.endsWith('"'),
    };
    if (value.text.length > 0) values[name].push(value);
    at = FILTER.lastIndex;
    tail = { kind: name, value, start: at - raw.length };
  }
  return {
    text: words.join(" "),
    projects: values.project,
    statuses: values.status,
    titles: values.thread,
    tail,
  };
}

export function hasSidebarSearchFilters(search: SidebarSearch): boolean {
  return search.projects.length + search.statuses.length + search.titles.length > 0;
}

const titleQuery = (value: FilterValue) => (value.quoted ? `"${value.text}"` : value.text);

/** What the server searches: the plain words, or a lone `thread:` value against titles. */
export function sidebarSearchServerQuery(search: SidebarSearch): {
  readonly query: string;
  readonly titlesOnly: boolean;
} {
  const title = search.titles[0];
  return search.text.length > 0 || title === undefined
    ? { query: search.text, titlesOnly: false }
    : { query: titleQuery(title), titlesOnly: true };
}

/** The words to mark in result titles. */
export function sidebarSearchHighlight(search: SidebarSearch): string {
  return [...search.titles.map((title) => title.text), search.text].join(" ").trim();
}

const searchName = (name: string) => name.replaceAll('"', " ").trim().toLowerCase();

function rankByName<T>(items: ReadonlyArray<T>, query: string, nameOf: (item: T) => string): T[] {
  const folded = foldSearchQuery(query);
  if (folded.length === 0) return [...items];
  return rankSearchItems(items, (item, options) =>
    scoreSearchTerms(folded, [nameOf(item)], options),
  ).map(({ item }) => item);
}

/** The projects a query's `project:` filters name, or null when it has none. */
export function matchSearchProjects<T extends { readonly displayName: string }>(
  projects: ReadonlyArray<T>,
  search: SidebarSearch,
): ReadonlyArray<T> | null {
  if (search.projects.length === 0) return null;
  const matched = new Set(
    search.projects.flatMap((value) => {
      const named = value.quoted
        ? projects.filter((project) => searchName(project.displayName) === searchName(value.text))
        : [];
      return named.length > 0
        ? named
        : rankByName(projects, value.text, (project) => project.displayName);
    }),
  );
  return projects.filter((project) => matched.has(project));
}

function matchStatuses(value: FilterValue): ReadonlyArray<SidebarSearchStatus> {
  const name = value.text.toLowerCase();
  const exact = SIDEBAR_SEARCH_STATUSES.find((status) => status === name);
  return exact !== undefined
    ? [exact]
    : rankByName(SIDEBAR_SEARCH_STATUSES, value.text, (status) => status);
}

/** Whether the search can list settled threads but gives the server no words to find them by. */
export function matchesOlderSettled(search: SidebarSearch): boolean {
  return (
    search.text.length === 0 &&
    search.titles.length === 0 &&
    (search.statuses.length === 0
      ? search.projects.length > 0
      : search.statuses.some((value) => matchStatuses(value).includes("settled")))
  );
}

type SearchedThread = Pick<EnvironmentThreadShell, "environmentId" | "projectId" | "title"> &
  ThreadListRowStatusInput;

function threadHasStatus(
  thread: SearchedThread,
  status: SidebarSearchStatus,
  section: string | undefined,
  wokeAt: string | null,
): boolean {
  if (status === "settled" || status === "snoozed" || status === "pinned") {
    return section === status;
  }
  if (status === "active") return section !== "settled" && section !== "snoozed";
  const rowStatus = resolveThreadListRowStatus(thread);
  switch (status) {
    case "working":
      return rowStatus === "working" || rowStatus === "preparing";
    case "input":
      return rowStatus === "input" || rowStatus === "action" || rowStatus === "request";
    case "done":
      return rowStatus === "ready" && hasUnseenCompletion(thread);
    case "woke":
      return (
        rowStatus === "ready" &&
        section !== "settled" &&
        wokeAt !== null &&
        !(Date.parse(thread.lastVisitedAt ?? "") >= Date.parse(wokeAt))
      );
    default:
      return rowStatus === status;
  }
}

/** Keeps the threads every kind of filter accepts, in their order. */
export function filterThreadsBySearch<T extends SearchedThread>(
  threads: ReadonlyArray<T>,
  search: SidebarSearch,
  context: {
    readonly projectKeys: ReadonlySet<string> | null;
    readonly sectionOf: (thread: T) => string | undefined;
    readonly lastVisitedAtOf: (thread: T) => string | null | undefined;
    /** When a snooze ended, or null while it runs or without one. */
    readonly wokeAtOf: (thread: T) => string | null;
  },
): ReadonlyArray<T> {
  if (!hasSidebarSearchFilters(search)) return threads;
  const statuses = new Set(search.statuses.flatMap(matchStatuses));
  const titles = search.titles.map(titleQuery);
  return threads.filter((thread) => {
    if (
      context.projectKeys !== null &&
      !context.projectKeys.has(`${thread.environmentId}:${thread.projectId}`)
    ) {
      return false;
    }
    if (titles.length > 0 && !titles.some((title) => threadTitleMatchesQuery(thread.title, title)))
      return false;
    if (search.statuses.length === 0) return true;
    const visited = { ...thread, lastVisitedAt: context.lastVisitedAtOf(thread) };
    const section = context.sectionOf(thread);
    const wokeAt = context.wokeAtOf(thread);
    return [...statuses].some((status) => threadHasStatus(visited, status, section, wokeAt));
  });
}

export type SidebarSearchSuggestion = (
  | { readonly kind: "filter"; readonly value: SidebarSearchFilterName }
  | { readonly kind: "status"; readonly value: SidebarSearchStatus }
  | { readonly kind: "project"; readonly value: string }
) & {
  readonly label: string;
  /** The whole query once this is accepted. */
  readonly query: string;
};

const PROJECT_SUGGESTION_LIMIT = 8;
// One letter starts too many ordinary words, and two too many names.
const FILTER_NAME_MIN_LENGTH = 2;
const FILTER_VALUE_MIN_LENGTH = 3;
const WORD_SUGGESTION_LIMIT = 3;

const quotedProject = (name: string) => `"${name.replaceAll('"', " ").trim()}" `;

const hasWordStart = (name: string, start: string) =>
  [...name.matchAll(/[\p{L}\p{N}]+/gu)].some(({ index }) =>
    name.slice(index).toLowerCase().startsWith(start),
  );

/** The filters an ordinary word could mean, so nobody has to know them to find them. */
function wordSuggestions(
  before: string,
  word: string,
  projectNames: ReadonlyArray<string>,
): ReadonlyArray<SidebarSearchSuggestion> {
  if (word.length < FILTER_NAME_MIN_LENGTH) return [];
  const filters = FILTER_WORDS.filter(([name]) => name.startsWith(word)).map(([name, value]) => ({
    kind: "filter" as const,
    value,
    label: `${name}:`,
    query: `${before}${name}:`,
  }));
  if (word.length < FILTER_VALUE_MIN_LENGTH) return filters;
  const statuses = SIDEBAR_SEARCH_STATUSES.filter((status) => status.startsWith(word)).map(
    (status) => ({
      kind: "status" as const,
      value: status,
      label: `status:${status}`,
      query: `${before}status:${status} `,
    }),
  );
  const projects = projectNames
    .filter((name) => hasWordStart(name, word))
    .map((name) => ({
      kind: "project" as const,
      value: name,
      label: `project:${name}`,
      query: `${before}project:${quotedProject(name)}`,
    }));
  return [...filters, ...statuses, ...projects].slice(0, WORD_SUGGESTION_LIMIT);
}

/** Every filter by its main name, for a search with nothing typed yet. */
export const SIDEBAR_SEARCH_FILTERS: ReadonlyArray<SidebarSearchSuggestion> = FILTER_NAMES.map(
  (value) => ({ kind: "filter", value, label: `${value}:`, query: `${value}:` }),
);

/** What Tab can complete at the end of the query, best first. */
export function sidebarSearchSuggestions(
  query: string,
  search: SidebarSearch,
  projects: ReadonlyArray<{ readonly displayName: string }>,
): ReadonlyArray<SidebarSearchSuggestion> {
  const { tail } = search;
  if (tail === null || tail.kind === "thread") return [];
  const before = query.slice(0, tail.start);
  const projectNames = [...new Set(projects.map((project) => project.displayName))];
  if (tail.kind === "word") {
    return wordSuggestions(before, tail.text.toLowerCase(), projectNames);
  }
  if (tail.kind === "status") {
    const typed = tail.value.text.toLowerCase();
    if (SIDEBAR_SEARCH_STATUSES.some((status) => status === typed)) return [];
    return rankByName(SIDEBAR_SEARCH_STATUSES, typed, (status) => status).map((status) => ({
      kind: "status",
      value: status,
      label: status,
      query: `${before}${status} `,
    }));
  }
  if (tail.value.quoted) return [];
  return rankByName(projectNames, tail.value.text, (name) => name)
    .slice(0, PROJECT_SUGGESTION_LIMIT)
    .map((name) => ({
      kind: "project",
      value: name,
      label: name,
      query: `${before}${quotedProject(name)}`,
    }));
}
