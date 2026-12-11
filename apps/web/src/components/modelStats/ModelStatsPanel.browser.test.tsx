import type { ModelStatsMetric, ModelStatsSnapshot } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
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
