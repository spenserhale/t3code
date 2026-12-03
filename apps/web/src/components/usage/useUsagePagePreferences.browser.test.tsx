import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const KEY = "t3code:usage-page-preferences:v1";
const central = vi.hoisted(() => ({
  namespace: { writable: false, value: null } as {
    writable: boolean;
    value: Record<string, unknown> | null;
  },
  write: (() => {}) as (...args: unknown[]) => unknown,
}));

vi.mock(import("~/state/central"), async (original) => ({
  ...(await original()),
  useCentralNamespace: (() => central.namespace) as never,
  useWriteCentral: (() => central.write) as never,
}));

import { useUsagePagePreferences } from "./useUsagePagePreferences";

function Probe() {
  const [preferences, update] = useUsagePagePreferences();
  return (
    <div>
      <p>metric: {preferences.metric}</p>
      <button type="button" onClick={() => update({ metric: "cost" })}>
        Cost
      </button>
    </div>
  );
}

const saved = () => JSON.parse(localStorage.getItem(KEY) ?? "null");

function arrange() {
  localStorage.clear();
  central.write = vi.fn(async () => ({ status: "saved" }));
}

describe("Usage page preferences with a central server", () => {
  it("shows central's over this device's, and saves a change to both", async () => {
    arrange();
    localStorage.setItem(KEY, JSON.stringify({ metric: "tokens", windowDays: 7 }));
    central.namespace = { writable: true, value: { metric: "limits", windowDays: 30 } };
    await using _screen = await render(<Probe />);
    await expect.element(page.getByText("metric: limits")).toBeVisible();

    await page.getByRole("button", { name: "Cost" }).click();
    await expect.element(page.getByText("metric: cost")).toBeVisible();
    expect(central.write).toHaveBeenCalledWith(
      "usagePage",
      { metric: "cost", windowDays: 30 },
      { syncOthers: false },
    );
    expect(saved()).toEqual({ metric: "cost", windowDays: 30 });
  });

  it("writes only the changed key over what central holds, keeping keys this build does not read", async () => {
    arrange();
    central.namespace = {
      writable: true,
      value: { metric: "limits", windowDays: 30, chartStyle: "bars" },
    };
    await using _screen = await render(<Probe />);
    await expect.element(page.getByText("metric: limits")).toBeVisible();

    await page.getByRole("button", { name: "Cost" }).click();
    expect(central.write).toHaveBeenCalledWith(
      "usagePage",
      { metric: "cost", windowDays: 30, chartStyle: "bars" },
      { syncOthers: false },
    );
  });

  it("writes only the changed key over central's set when this build cannot read it", async () => {
    arrange();
    localStorage.setItem(KEY, JSON.stringify({ metric: "tokens", windowDays: 7 }));
    central.namespace = { writable: true, value: { metric: "unknown", windowDays: 90 } };
    await using _screen = await render(<Probe />);
    await expect.element(page.getByText("metric: tokens")).toBeVisible();

    await page.getByRole("button", { name: "Cost" }).click();
    expect(central.write).toHaveBeenCalledWith(
      "usagePage",
      { metric: "cost", windowDays: 90 },
      { syncOthers: false },
    );
  });

  it("keeps this device's while central holds none, and the first change goes to central", async () => {
    arrange();
    localStorage.setItem(
      KEY,
      JSON.stringify({ metric: "tokens", windowDays: 7, hiddenProviders: ["codex"] }),
    );
    central.namespace = { writable: true, value: null };
    await using _screen = await render(<Probe />);
    await expect.element(page.getByText("metric: tokens")).toBeVisible();

    await page.getByRole("button", { name: "Cost" }).click();
    expect(central.write).toHaveBeenCalledWith(
      "usagePage",
      { metric: "cost", windowDays: 7, hiddenProviders: ["codex"] },
      { syncOthers: false },
    );
  });

  it("keeps a change on this device while only a copy of central is reachable", async () => {
    arrange();
    central.namespace = { writable: false, value: { metric: "limits", windowDays: 30 } };
    await using _screen = await render(<Probe />);
    await expect.element(page.getByText("metric: limits")).toBeVisible();

    await page.getByRole("button", { name: "Cost" }).click();
    await expect.element(page.getByText("metric: cost")).toBeVisible();
    expect(central.write).not.toHaveBeenCalled();
    expect(saved()).toEqual({ metric: "cost", windowDays: 30 });
  });

  it("follows central live, then stops after a change on this page", async () => {
    arrange();
    central.namespace = { writable: true, value: { metric: "limits", windowDays: 30 } };
    await using screen = await render(<Probe />);
    await expect.element(page.getByText("metric: limits")).toBeVisible();

    central.namespace = { writable: true, value: { metric: "tokens", windowDays: 30 } };
    await screen.rerender(<Probe />);
    await expect.element(page.getByText("metric: tokens")).toBeVisible();

    await page.getByRole("button", { name: "Cost" }).click();
    central.namespace = { writable: true, value: { metric: "limits", windowDays: 90 } };
    await screen.rerender(<Probe />);
    await expect.element(page.getByText("metric: cost")).toBeVisible();
  });

  it("keeps a change on the page and this device when the central write fails", async () => {
    arrange();
    central.write = vi.fn(async () => ({ status: "failed", error: "offline" }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    central.namespace = { writable: true, value: { metric: "limits", windowDays: 30 } };
    await using _screen = await render(<Probe />);

    await page.getByRole("button", { name: "Cost" }).click();
    await expect.element(page.getByText("metric: cost")).toBeVisible();
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
    expect(saved()).toEqual({ metric: "cost", windowDays: 30 });
    logged.mockRestore();
  });

  it("falls back to this device's set when central's cannot be read", async () => {
    arrange();
    localStorage.setItem(KEY, JSON.stringify({ metric: "tokens", windowDays: 7 }));
    central.namespace = { writable: true, value: { metric: "unknown", windowDays: 7 } };
    await using _screen = await render(<Probe />);
    await expect.element(page.getByText("metric: tokens")).toBeVisible();
    expect(saved()).toEqual({ metric: "tokens", windowDays: 7 });
  });

  it("stores central's set on this device while nothing has changed here", async () => {
    arrange();
    localStorage.setItem(KEY, JSON.stringify({ metric: "tokens", windowDays: 7 }));
    central.namespace = { writable: true, value: { metric: "limits", windowDays: 30 } };
    await using _screen = await render(<Probe />);
    await expect.element(page.getByText("metric: limits")).toBeVisible();
    await vi.waitFor(() => expect(saved()).toEqual({ metric: "limits", windowDays: 30 }));
  });
});
