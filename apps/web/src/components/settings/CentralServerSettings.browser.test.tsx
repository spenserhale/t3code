import "~/index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { CentralServerRow } from "./CentralServerSettings";

const central = { environmentId: EnvironmentId.make("studio"), label: "Studio" };
const now = Date.parse("2026-12-02T10:00:00.000Z");

describe("CentralServerRow", () => {
  it("shows a follower's last sync and error, and runs the action clicked", async () => {
    const onAction = vi.fn();
    await using _screen = await render(
      <CentralServerRow
        label="Desktop"
        nowMs={now}
        running={null}
        onAction={onAction}
        row={{
          status: {
            kind: "follower",
            central,
            lastPulledAt: "2026-12-02T09:55:00.000Z",
            lastError: "Studio is not a central server.",
          },
          actions: [{ kind: "sync-now" }, { kind: "link", central }, { kind: "stop-following" }],
          linksOff: false,
        }}
      />,
    );
    await expect.element(page.getByText("Follows Studio · synced 5m ago")).toBeVisible();
    await expect.element(page.getByText("Studio is not a central server.")).toBeVisible();
    await page.getByRole("button", { name: "Link again" }).click();
    expect(onAction).toHaveBeenLastCalledWith({ kind: "link", central });
    await page.getByRole("button", { name: "Sync now" }).click();
    expect(onAction).toHaveBeenLastCalledWith({ kind: "sync-now" });
  });

  it("names the central server a machine can follow or link to", async () => {
    await using _screen = await render(
      <CentralServerRow
        label="Server"
        nowMs={now}
        running={null}
        onAction={() => {}}
        row={{ status: { kind: "none" }, actions: [{ kind: "link", central }], linksOff: false }}
      />,
    );
    await expect.element(page.getByText("Not following a central server")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Link to Studio" })).toBeEnabled();
  });

  it("shows the running action's progress and holds the row", async () => {
    await using _screen = await render(
      <CentralServerRow
        label="Desktop"
        nowMs={now}
        running="sync-now"
        onAction={() => {}}
        row={{
          status: { kind: "follower", central, lastPulledAt: null, lastError: null },
          actions: [{ kind: "sync-now" }, { kind: "stop-following" }],
          linksOff: false,
        }}
      />,
    );
    await expect.element(page.getByRole("button", { name: "Syncing…" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Stop following" })).toBeDisabled();
  });

  it("holds the actions while one runs, and says when a policy turns linked environments off", async () => {
    await using _screen = await render(
      <CentralServerRow
        label="Studio"
        nowMs={now}
        running="stop-central"
        onAction={() => {}}
        row={{ status: { kind: "central" }, actions: [{ kind: "stop-central" }], linksOff: true }}
      />,
    );
    await expect.element(page.getByRole("button", { name: "Stopping…" })).toBeDisabled();
    await expect
      .element(page.getByText(/managed policy turns linked environments off/))
      .toBeVisible();
  });
});
