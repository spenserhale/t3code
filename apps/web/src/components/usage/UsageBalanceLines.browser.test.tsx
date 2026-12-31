import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

function opencodeProvider(usageLimits: NonNullable<ServerProvider["usageLimits"]>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("opencode_unlid"),
    driver: ProviderDriverKind.make("opencode"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

const unlidSubscription = {
  id: "unlid",
  label: "Unlid",
  credentialFingerprint: "unlid-key",
  checkedAt,
  windowIds: [],
};

function deskPresentation(providers: readonly ServerProvider[]) {
  return new Map([
    [
      EnvironmentId.make("desk"),
      { entry: { target: { label: "Desk" } }, serverConfig: { providers } },
    ],
  ]);
}

describe("UsageLimitsPooled pay-as-you-go balances", () => {
  it("shows the balance lines for a windowless account, with no meter, beside a sibling bar", async () => {
    const presentations = deskPresentation([
      opencodeProvider({
        checkedAt,
        windows: [{ id: "go_5h", kind: "session", label: "Go", usedPercent: 40 }],
        subscriptions: [
          {
            ...unlidSubscription,
            balance: { balanceUsd: 4.99, heldUsd: 0.01, monthSpendUsd: 14.82 },
          },
          {
            id: "opencode-go",
            label: "OpenCode Go",
            credentialFingerprint: "go-key",
            checkedAt,
            windowIds: ["go_5h"],
          },
        ],
      }),
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("$4.99 left")).toBeVisible();
    await expect.element(screen.getByText("held $0.01 · $14.82 this month")).toBeVisible();
    const balanceColumn = screen.getByText("$4.99 left").element().closest("div");
    // The column is text only; segment buttons, meter images, and progressbars are all quota shapes.
    expect(
      balanceColumn?.querySelectorAll("button, [role='img'], [role='progressbar']"),
    ).toHaveLength(0);
    await expect
      .element(screen.getByRole("button", { name: "OpenCode Go: 60% left" }))
      .toBeVisible();
  });

  it("shows only the balance when the account reports nothing else", async () => {
    const presentations = deskPresentation([
      opencodeProvider({
        checkedAt,
        windows: [],
        subscriptions: [{ ...unlidSubscription, balance: { balanceUsd: 12 } }],
      }),
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("$12.00 left")).toBeVisible();
    expect(screen.container.textContent).not.toContain("held");
    expect(screen.container.textContent).not.toContain("this month");
    // Nothing else in the pool reports windows, so no meter may mount anywhere.
    expect(screen.container.querySelectorAll("button, [role='progressbar']")).toHaveLength(0);
  });

  it("renders an all-zero balance honestly", async () => {
    const presentations = deskPresentation([
      opencodeProvider({
        checkedAt,
        windows: [],
        subscriptions: [
          { ...unlidSubscription, balance: { balanceUsd: 0, heldUsd: 0, monthSpendUsd: 0 } },
        ],
      }),
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("$0.00 left")).toBeVisible();
    await expect.element(screen.getByText("held $0.00 · $0.00 this month")).toBeVisible();
  });

  it("scopes credit lines by windowId, renders windowNotes, and shows balance beside windows", async () => {
    const presentations = deskPresentation([
      opencodeProvider({
        checkedAt,
        windows: [
          {
            id: "openrouter_budget_weekly",
            kind: "weekly",
            label: "OpenRouter · Weekly budget",
            usedPercent: 10,
            resetsAt: "2026-10-26T00:00:00.000Z",
          },
          {
            id: "openrouter_free_daily",
            kind: "other",
            label: "OpenRouter · Free daily",
            usedPercent: 1.2,
            resetsAt: "2026-10-26T00:00:00.000Z",
          },
        ],
        subscriptions: [
          {
            id: "openrouter",
            label: "OpenRouter",
            credentialFingerprint: "or-key",
            checkedAt,
            windowIds: ["openrouter_budget_weekly", "openrouter_free_daily"],
            credit: {
              windowId: "openrouter_budget_weekly",
              allowanceUsd: 50,
              balanceUsd: 45,
              periodStart: "2026-10-19T00:00:00.000Z",
              periodEnd: "2026-10-26T00:00:00.000Z",
            },
            windowNotes: {
              openrouter_free_daily: "12 / 1,000 free requests · 20/min",
            },
            balance: { balanceUsd: 4.6, monthSpendUsd: 0.39 },
          },
        ],
      }),
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    // Budget credit appears only once (under the weekly budget bar, not under free daily).
    const creditMatches = screen.container.textContent?.match(/\$5\.00 of \$50 used/g) ?? [];
    expect(creditMatches).toHaveLength(1);
    await expect.element(screen.getByText("12 / 1,000 free requests · 20/min")).toBeVisible();
    await expect.element(screen.getByText("$4.60 left", { exact: false })).toBeVisible();
    await expect.element(screen.getByText("$0.39 this month")).toBeVisible();
  });
});
