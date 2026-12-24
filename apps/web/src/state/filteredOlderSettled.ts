import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { OlderSettledScope } from "@t3tools/client-runtime/state/threads";

import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "./olderSettledShelf";
import { THREAD_SEARCH_DEBOUNCE_MS, useDebouncedValue } from "./queries";

/**
 * Pages in the older settled threads a word-free search can list. The server finds older threads
 * only by words, so filters alone would miss every one the shell leaves out.
 */
export function useFilteredOlderSettled(input: {
  /** Where the filters look, or none when they cannot match a settled thread. */
  readonly scopes: ReadonlyArray<OlderSettledScope>;
  /** Every loaded thread in scope, in any section. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** The loaded threads the filters accept. */
  readonly matched: ReadonlyArray<EnvironmentThreadShell>;
  readonly visibleCount: number;
}) {
  const active = input.scopes.length > 0;
  const scopesKey = JSON.stringify(input.scopes);
  const readScopesKey = useDebouncedValue(scopesKey, THREAD_SEARCH_DEBOUNCE_MS);
  const shelf = useOlderSettledShelf({
    scopes: JSON.parse(readScopesKey) as ReadonlyArray<OlderSettledScope>,
    expanded: active,
    visibleCount: active ? input.visibleCount : 0,
  });
  const listed = active ? input.matched.filter(shelf.isListed) : input.matched;
  const failed = useOlderSettledShelfGrowth(shelf, listed);
  const canLoad =
    active &&
    [...shelf.environments.values()].some(
      ({ older, pages }) => older !== null && pages.frontier !== null,
    );
  const unloaded = canLoad ? shelf.unloadedCount(input.threads) : 0;
  return {
    listed,
    hiddenCount: Math.max(0, input.matched.length + unloaded - input.visibleCount),
    isPending: active && !failed && (scopesKey !== readScopesKey || unloaded > 0),
    failed,
    retry: shelf.retry,
  };
}
