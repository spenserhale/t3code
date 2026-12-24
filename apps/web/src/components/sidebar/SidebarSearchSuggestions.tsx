import { msg, useGT, useMessages } from "gt-react";

import type { SidebarSearchStatus, SidebarSearchSuggestion } from "../../sidebarSearchFilters";
import { Kbd } from "../ui/kbd";
import { SidebarMenuButton } from "../ui/sidebar";

const FILTER_HINTS = {
  project: msg("Threads in a project"),
  status: msg("Settled, working, done…"),
  thread: msg("Titles only"),
};

/** Only the statuses whose name does not say enough. */
const STATUS_HINTS: { readonly [status in SidebarSearchStatus]?: string } = {
  active: msg("Not settled or snoozed"),
  input: msg("Waiting for you"),
  done: msg("Finished, not opened"),
  woke: msg("Woke from snooze"),
};

// The list opens above the other results, in a sidebar that may be scrolled down.
const scrollIntoViewOnOpen = (node: HTMLElement | null) => {
  node?.scrollIntoView({ block: "nearest" });
};

/** What can start or complete the search query, as options above the other results. */
export function SidebarSearchSuggestions(props: {
  suggestions: ReadonlyArray<SidebarSearchSuggestion>;
  /** Index of the highlighted option; at or past the end when another result is highlighted. */
  activeIndex: number;
  /** The one Tab accepts. */
  tabSuggestion: SidebarSearchSuggestion | undefined;
  optionId: (index: number) => string;
  scrollActive: ((node: HTMLElement | null) => void) | undefined;
  onHighlight: (index: number) => void;
  onAccept: (suggestion: SidebarSearchSuggestion) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <ul
      ref={scrollIntoViewOnOpen}
      id="sidebar-thread-search-suggestions"
      role="listbox"
      aria-label={gt`Search filters`}
      className="flex flex-col gap-px border-sidebar-border not-last:mb-1 not-last:border-b not-last:pb-1"
    >
      {props.suggestions.map((suggestion, index) => {
        const isActive = props.activeIndex === index;
        const hint =
          suggestion.kind === "filter"
            ? FILTER_HINTS[suggestion.value]
            : suggestion.kind === "status"
              ? STATUS_HINTS[suggestion.value]
              : undefined;
        return (
          <li key={suggestion.query} role="presentation">
            <SidebarMenuButton
              type="button"
              role="option"
              tabIndex={-1}
              id={props.optionId(index)}
              aria-selected={isActive}
              isActive={isActive}
              ref={isActive ? props.scrollActive : undefined}
              onMouseMove={() => {
                if (!isActive) props.onHighlight(index);
              }}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => props.onAccept(suggestion)}
            >
              <span
                className="max-w-full min-w-0 shrink-0 truncate text-sidebar-foreground"
                dir="auto"
              >
                {suggestion.label}
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-sidebar-muted-foreground">
                {hint === undefined ? null : m(hint)}
              </span>
              {suggestion === props.tabSuggestion ? <Kbd aria-hidden>Tab</Kbd> : null}
            </SidebarMenuButton>
          </li>
        );
      })}
    </ul>
  );
}
