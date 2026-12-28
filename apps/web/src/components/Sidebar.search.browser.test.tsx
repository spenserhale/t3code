import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import * as primaryAuth from "~/environments/primary/auth";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useSearchQueryHistoryStore } from "~/searchQueryHistoryStore";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/components/ThreadRouteView", () => ({ ThreadRouteView: () => null }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const first = threadWithHistory("search-first", 1);
const second = threadWithHistory("search-second", 1);
const older = { ...threadWithHistory("search-older", 1), olderSettled: true as const };
const storageKey = "t3code:thread-search-history:v1";

// Mounts the whole app on the second thread with `history` as the saved recent searches.
// Each test mounts its own app: one long flow overran the per-test timeout on slow CI runners.
async function openSearchApp(
  history: ReadonlyArray<string> = [],
  settings: Partial<typeof DEFAULT_CLIENT_SETTINGS> = {},
  threads: Parameters<typeof installFakeEnvironment>[0] = [first, second],
) {
  await using stack = new AsyncDisposableStack();
  const searchHistory = useSearchQueryHistoryStore.getState();
  searchHistory.clear();
  for (const query of history) searchHistory.remember(query);
  stack.use(installFakeEnvironment(threads));
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  await page.viewport(1400, 900);
  const screen = stack.use(
    await openApp(`/${ENVIRONMENT_ID}/${second.id}`, () => {
      __setClientSettingsForTests({
        ...DEFAULT_CLIENT_SETTINGS,
        onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
        ...settings,
      });
    }),
  );
  await vi.waitFor(() => {
    expect(screen.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`);
  });
  return {
    app: stack.move(),
    router: screen.router,
    search: screen.getByRole("combobox", { name: "Search threads" }),
    results: screen.getByRole("listbox", { name: "Thread search results" }),
    recent: screen.getByRole("listbox", { name: "Recent searches" }),
    clearHistory: screen.getByRole("button", { name: "Clear search history" }),
    clearSearch: screen.getByRole("button", { name: "Clear thread search" }),
  };
}

it("keeps the search query and results after opening a result", async () => {
  const { app, router, search, results } = await openSearchApp();
  await using _app = app;
  await userEvent.fill(search, "search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);

  await results.getByRole("option", { name: new RegExp(first.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
  await expect.element(search).toHaveValue("search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);

  // The mounted second row moves up, and a click on it must use its new place and query.
  await userEvent.fill(search, "search-second");
  await expect.element(results.getByRole("option")).toHaveLength(1);
  await results.getByRole("option", { name: new RegExp(second.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`);
  });
  expect(useSearchQueryHistoryStore.getState().queries[0]).toBe("search-second");
});

it("reopens and clears recent searches", async () => {
  const { app, search, results, recent, clearSearch, clearHistory } = await openSearchApp([
    "search-",
  ]);
  await using _app = app;
  await expect.element(recent).not.toBeInTheDocument();
  await search.click();
  const saved = recent.getByRole("option", { name: "search-", exact: true });
  await expect.element(saved).toBeVisible();
  await userEvent.fill(search, "no matching thread");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(recent.getByRole("option", { name: "no matching thread" })).toBeVisible();
  await saved.click();
  await expect.element(search).toHaveValue("search-");
  await expect.element(search).toHaveFocus();
  await expect.element(results.getByRole("option")).toHaveLength(2);
  await clearSearch.click();
  await expect.element(saved).toHaveLength(1);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(search).toHaveValue("search-");
  await userEvent.keyboard("{Escape}{Escape}");
  await expect.element(recent).not.toBeInTheDocument();
  await search.click();
  await clearHistory.click();
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");
  await expect.element(recent).not.toBeInTheDocument();
});

it("completes typed filters and narrows the results by them", async () => {
  const { app, search, results, router } = await openSearchApp([], {
    sidebarSearchFiltersEnabled: true,
  });
  await using _app = app;
  const filters = page.getByRole("listbox", { name: "Search filters" });
  const highlighted = (name: RegExp) => filters.getByRole("option", { name, selected: true });

  await userEvent.fill(search, "proj");
  await expect.element(filters.getByRole("option", { name: /^project:/ })).toBeVisible();
  await userEvent.keyboard("{Tab}");
  await expect.element(search).toHaveValue("project:");
  await expect.element(highlighted(/^render/)).toBeVisible();
  await userEvent.keyboard("rend{Tab}");
  await expect.element(search).toHaveValue('project:"render" ');
  await expect.element(search).toHaveFocus();
  await expect.element(filters).not.toBeInTheDocument();
  await expect.element(results.getByRole("option")).toHaveLength(2);

  await userEvent.keyboard("s:");
  await expect.element(filters.getByRole("option")).toHaveLength(12);
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(highlighted(/^snoozed/)).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(search).toHaveValue('project:"render" s:snoozed ');
  await expect.element(results).not.toBeInTheDocument();

  await userEvent.fill(search, "t:first");
  await expect.element(results.getByRole("option")).toHaveLength(1);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
});

it("names the filters while Search is empty, and recalls searches as before", async () => {
  const { app, search, recent } = await openSearchApp(["search-"], {
    sidebarSearchFiltersEnabled: true,
  });
  await using _app = app;
  const filters = page.getByRole("listbox", { name: "Search filters" });
  await search.click();
  await expect.element(filters.getByRole("option")).toHaveLength(3);
  await expect.element(recent.getByRole("option")).toHaveLength(1);
  await userEvent.keyboard("{Tab}");
  await expect.element(search).not.toHaveFocus();
  await expect.element(search).toHaveValue("");

  await search.click();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(search).toHaveValue("search-");
  await userEvent.keyboard("{Escape}{ArrowDown}{ArrowUp}{Tab}");
  await expect.element(search).toHaveValue("thread:");
  await userEvent.keyboard("{Escape}{Escape}");
  await expect.element(filters).not.toBeInTheDocument();
});

it("lists settled threads the shell left out", async () => {
  const { app, search, results } = await openSearchApp([], { sidebarSearchFiltersEnabled: true }, [
    second,
    older,
  ]);
  await using _app = app;
  await userEvent.fill(search, "s:settled");
  await expect.element(results.getByRole("option", { name: /search-older/ })).toBeVisible();
  await expect.element(results.getByRole("option")).toHaveLength(1);
  await userEvent.fill(search, "p:render");
  await expect.element(results.getByRole("option")).toHaveLength(2);
  await expect.element(results.getByText("Settled", { exact: true })).toBeVisible();
});

it("searches filter names as plain words while search filters are off", async () => {
  const { app, search, results } = await openSearchApp();
  await using _app = app;
  await userEvent.fill(search, "t:search-");
  await expect.element(page.getByText("Searching thread messages…")).toBeVisible();
  await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
  await userEvent.fill(search, "search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);
});

it("shares recent searches across tabs and keeps them for the session when storage is full", async () => {
  const { app, router, search, results, recent, clearHistory } = await openSearchApp();
  await using _app = app;
  localStorage.setItem(
    storageKey,
    JSON.stringify({ state: { queries: ["other tab"] }, version: 0 }),
  );
  await userEvent.fill(search, "current tab");
  await userEvent.keyboard("{Escape}");
  await expect.element(recent.getByRole("option", { name: "other tab" })).toBeVisible();
  localStorage.removeItem(storageKey);
  window.dispatchEvent(new StorageEvent("storage", { key: storageKey, storageArea: localStorage }));
  await expect.element(recent).not.toBeInTheDocument();

  const setItem = Storage.prototype.setItem;
  using _quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === storageKey) throw new DOMException("Storage is full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
  await userEvent.fill(search, "search-");
  await results.getByRole("option", { name: new RegExp(first.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
  await userEvent.fill(search, "session only");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(recent.getByRole("option", { name: "search-" })).toBeVisible();
  await expect.element(recent.getByRole("option", { name: "session only" })).toBeVisible();
  await clearHistory.click();
  await expect.element(recent).not.toBeInTheDocument();
});

it("widens the header icon buttons' touch targets without covering each other", async () => {
  const touch = async (enabled: boolean) => {
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled, maxTouchPoints: 1 });
  };
  await touch(true);
  await using _touch = { [Symbol.asyncDispose]: () => touch(false) };
  const { app } = await openSearchApp();
  await using _app = app;
  const projectsLocator = page.getByRole("combobox", { name: "Projects" });
  await expect.element(projectsLocator).toBeVisible();
  const projects = projectsLocator.element();
  const newThread = page.getByRole("button", { name: "New thread" }).element();
  const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("button");
  const box = newThread.getBoundingClientRect();
  expect(hit(box.left + box.width / 2, box.bottom + 8)).toBe(newThread);
  const edge = projects.getBoundingClientRect();
  expect(hit(edge.right - 2, edge.top + edge.height / 2)).toBe(projects);
});
