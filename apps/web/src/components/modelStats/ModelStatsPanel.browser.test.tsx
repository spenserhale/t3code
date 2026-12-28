import type { ModelStatsMetric, ModelStatsSnapshot } from "@t3tools/contracts/modelStats";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ModelStatsPanel } from "./ModelStatsPanel";
import { CODING_AGENT_ROWS, MODEL_STATS_PROVIDERS } from "./modelStatsFixtures";

const entries = deriveProviderInstanceEntries(MODEL_STATS_PROVIDERS);
const snapshot: ModelStatsSnapshot = {
  codingAgent: { status: "ok", fetchedAt: "2026-12-11T05:00:00.000Z", rows: CODING_AGENT_ROWS },
  intelligence: { status: "missingKey", rows: [] },
};
const NOW = Date.parse("2026-12-11T08:00:00.000Z");

function setup(metric: ModelStatsMetric) {
  removeLocalStorageItem("t3code:model-stats-display:v1");
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, modelStatsMetric: metric });
}

const panel = () => (
  <ModelStatsPanel snapshot={snapshot} status="ready" instanceEntries={entries} nowMs={NOW} />
);

const count = (container: HTMLElement, selector: string) =>
  container.querySelectorAll(selector).length;

it("plots one point per model the user can run with the frontier", async () => {
  setup("codingAgent");
  await using screen = await render(panel());
  await expect.element(screen.getByText("Checked 3h ago")).toBeVisible();
  // Cursor's Opus 5.5 borrows Claude Code's row, so the model is plotted once.
  expect(count(screen.container, "[data-model-stats-point]")).toBe(4);
  expect(count(screen.container, "[data-model-stats-frontier]")).toBe(1);
  expect(count(screen.container, "[data-model-stats-point]:not([data-faded])")).toBe(4);
  await expect
    .element(screen.getByRole("link", { name: "Artificial Analysis" }))
    .toHaveAttribute("href", "https://artificialanalysis.ai/agents/coding-agents");
});

it("highlights a provider's efforts and fades the rest", async () => {
  setup("codingAgent");
  await using screen = await render(panel());
  const codex = screen.getByRole("button", { name: "Codex" });
  await userEvent.click(codex);
  await expect.element(codex).toHaveAttribute("aria-pressed", "true");
  const labels = () =>
    [...screen.container.querySelectorAll("[data-model-stats-label]")].map(
      (label) => label.textContent,
    );
  await vi.waitFor(() => expect(labels()).toEqual(expect.arrayContaining(["low", "medium"])));
  // Codex's two models each show five efforts; Claude's two models fade.
  expect(count(screen.container, "[data-model-stats-point]:not([data-faded])")).toBe(10);
  expect(count(screen.container, "[data-model-stats-point][data-faded]")).toBe(2);
  await userEvent.click(codex);
  await expect.element(codex).toHaveAttribute("aria-pressed", "false");
});

it("writes the chosen index to the client setting", async () => {
  setup("codingAgent");
  await using screen = await render(panel());
  await userEvent.click(screen.getByRole("button", { name: "Intelligence" }));
  await vi.waitFor(() => expect(getClientSettings().modelStatsMetric).toBe("intelligence"));
});

it("asks for an API key before showing the intelligence index", async () => {
  setup("intelligence");
  await using screen = await render(panel());
  await expect
    .element(screen.getByText(/API key in Settings to load the Intelligence Index/))
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Settings" }))
    .toHaveAttribute("href", "/settings/threads");
  expect(count(screen.container, "[data-model-stats-point]")).toBe(0);
});

it("flips a wide borrowed-harness tooltip before it overflows the panel", async ({
  onTestFinished,
}) => {
  setup("codingAgent");
  const { innerWidth, innerHeight } = window;
  onTestFinished(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(626, 700);
  const providers = MODEL_STATS_PROVIDERS.map((provider) =>
    provider.driver !== "cursor"
      ? provider
      : {
          ...provider,
          models: ["Kimi K3.1 Pro", "Muse Ember 1.1"].map((name) => ({
            name,
            slug: name,
            isCustom: false,
            capabilities: null,
          })),
        },
  );
  await using screen = await render(
    <ModelStatsPanel
      snapshot={snapshot}
      status="ready"
      instanceEntries={deriveProviderInstanceEntries(providers)}
      nowMs={NOW}
    />,
  );
  const hit = screen.getByRole("img", { name: /Kimi K3.1 Pro/ });
  await userEvent.hover(hit);
  const tooltip = screen.getByRole("tooltip");
  await expect.element(tooltip).toMatchTextContent("$2.94");
  const box = tooltip.element().getBoundingClientRect();
  const point = hit.element().getBoundingClientRect();
  const panel = screen.container.firstElementChild!;
  expect(box.right).toBeLessThanOrEqual(point.left);
  expect(box.left).toBeGreaterThanOrEqual(panel.getBoundingClientRect().left);
  expect(panel.scrollWidth).toBe(panel.clientWidth);

  // At phone width neither side fits. The same point must still show its entire cost.
  await page.viewport(365, 700);
  await userEvent.hover(hit);
  await expect.element(tooltip).toMatchTextContent("$2.94");
  const narrow = tooltip.element().getBoundingClientRect();
  expect(narrow.left).toBeGreaterThanOrEqual(panel.getBoundingClientRect().left);
  expect(narrow.right).toBeLessThanOrEqual(panel.getBoundingClientRect().right);
  expect(panel.scrollWidth).toBe(panel.clientWidth);
});

it("lists the plotted rows by descending score and keeps the dotted frontier when a provider expands", async () => {
  setup("codingAgent");
  const rows = CODING_AGENT_ROWS.map((row) =>
    row.model === "Claude Fable 5.2" && row.isDefault ? { ...row, score: 55.1 } : row,
  );
  const data = {
    codingAgent: { ...snapshot.codingAgent, rows },
    intelligence: {
      status: "ok",
      rows: [
        { model: "GPT-6.2 Sol", score: 66.4, costPerTaskUsd: 1.12 },
        { model: "GPT-6.2 Astra", score: 64.7, costPerTaskUsd: 2.12 },
        { model: "Claude Opus 5.5", score: 66.4, costPerTaskUsd: 1.98 },
      ],
    },
  } satisfies ModelStatsSnapshot;
  await using screen = await render(
    <ModelStatsPanel snapshot={data} status="ready" instanceEntries={entries} nowMs={NOW} />,
  );
  const table = screen.getByRole("button", { name: "Table" });
  await userEvent.click(table);
  const names = () =>
    screen
      .getByRole("rowheader")
      .elements()
      .map((element) => element.textContent);
  expect(names()).toEqual([
    expect.stringContaining("Claude Opus"),
    expect.stringContaining("Claude Fable"),
    expect.stringContaining("GPT-6.2 Astra"),
    expect.stringContaining("GPT-6.2 Sol"),
  ]);
  await expect
    .element(screen.getByRole("columnheader", { name: "Score" }))
    .toHaveAttribute("aria-sort", "descending");
  const toggle = screen.getByRole("switch", { name: "Pareto frontier only" });
  await userEvent.click(toggle);
  const frontier = names();
  expect(frontier).toHaveLength(3);
  expect(frontier.join(" ")).not.toContain("Claude Fable");
  await userEvent.click(screen.getByRole("button", { name: "Codex" }));
  expect(names()).toEqual(frontier);
  await userEvent.click(toggle);
  expect(names()).toHaveLength(12);
  await userEvent.click(toggle);
  await userEvent.click(screen.getByRole("button", { name: "Intelligence" }));
  await expect.element(screen.getByRole("table", { name: "Intelligence Index" })).toBeVisible();
  expect(names()).toHaveLength(1);
  await expect.element(screen.getByText("$1.12")).toBeVisible();
  await expect.element(screen.getByText("66.4")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Graph" }));
  expect(count(screen.container, "[data-model-stats-point]")).toBe(3);
  await userEvent.click(table);
  await expect.element(toggle).toBeChecked();
  await userEvent.click(toggle);
  expect(names()).toEqual([
    expect.stringContaining("GPT-6.2 Sol"),
    expect.stringContaining("Claude Opus"),
    expect.stringContaining("GPT-6.2 Astra"),
  ]);
});
