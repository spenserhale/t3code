import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { UsageLimitsGlance } from "./UsageLimitsGlance";

const CHECKED_AT = "2026-12-28T08:00:00.000Z";
const RESETS_SOON = "2099-12-30T12:00:00.000Z";
const RESETS_LATER = "2099-12-31T12:00:00.000Z";

function makeAccount(
  overrides: Partial<Omit<LimitAccount, "limits">> & Pick<LimitAccount, "key">,
  windows: LimitAccount["limits"]["windows"],
): LimitAccount {
  return {
    driver: ProviderDriverKind.make("opencode"),
    displayName: null,
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: null,
    redeem: null,
    limits: { checkedAt: CHECKED_AT, windows },
    ...overrides,
  };
}

it("hides blocked 5h windows, colors 0% red, and dims fully exhausted rows", async () => {
  const accounts: LimitAccount[] = [
    makeAccount(
      {
        key: "claude-personal",
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude",
      },
      [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 63,
          windowDurationMins: 10_080,
          resetsAt: RESETS_SOON,
        },
        {
          id: "seven_day_fable",
          kind: "weekly",
          label: "Weekly · Fable",
          usedPercent: 100,
          windowDurationMins: 10_080,
          resetsAt: RESETS_SOON,
        },
      ],
    ),
    makeAccount(
      {
        key: "opencode-zai",
        driver: ProviderDriverKind.make("opencode"),
        displayName: "OpenCode · Z.ai",
      },
      [
        {
          id: "zai_5h",
          kind: "session",
          label: "5-hour",
          usedPercent: 0,
          windowDurationMins: 300,
        },
        {
          id: "zai_weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 100,
          windowDurationMins: 10_080,
          resetsAt: RESETS_LATER,
        },
      ],
    ),
  ];

  await using _screen = await render(
    <TooltipProvider>
      <div className="w-[560px] p-4">
        <UsageLimitsGlance accounts={accounts} presentations={new Map()} onOpenLimits={() => {}} />
      </div>
    </TooltipProvider>,
  );

  // OpenCode · Z.ai hides its unusable 5h window, shows Weekly 0% in red, and dims the whole row.
  const zaiGroup = page.getByRole("group", { name: "OpenCode · Z.ai" });
  await expect.element(zaiGroup).toBeVisible();
  expect(zaiGroup.element().getAttribute("data-exhausted")).toBe("true");
  // Exact, because the weekly reset countdown can itself read "26663d 5h".
  expect(zaiGroup.getByText("5h", { exact: true }).query()).toBeNull();
  expect(zaiGroup.element().textContent).not.toContain("5-hour");
  expect(zaiGroup.element().textContent).not.toContain("100%");
  const zaiTitle = zaiGroup.getByText("OpenCode · Z.ai");
  expect(zaiTitle.element().className).toContain("text-muted-foreground");
  const zaiZero = zaiGroup.getByText("0%");
  expect(zaiZero.element().className).toContain("text-destructive-foreground");
  expect(zaiZero.element().className).not.toContain("text-warning-foreground");

  // Claude · Overall (37%) stays active while its exhausted Fable subrow shows red 0%.
  const claudeGroup = page.getByRole("group", { name: "Claude" });
  await expect.element(claudeGroup).toBeVisible();
  expect(claudeGroup.element().getAttribute("data-exhausted")).toBeNull();
  const claudeTitle = claudeGroup.getByText("Claude");
  expect(claudeTitle.element().className).toContain("text-foreground");
  const fableZero = claudeGroup.getByText("0%");
  expect(fableZero.element().className).toContain("text-destructive-foreground");
  const overallRemaining = claudeGroup.getByText("37%");
  expect(overallRemaining.element().className).toContain("text-foreground");
});
