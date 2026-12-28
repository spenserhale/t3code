import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { PortalContainerContext } from "../ui/portal-container";
import { ComposerEffortColumn } from "./ComposerModelEffort";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");

function Picker({ keybindings = [] }: { keybindings?: ResolvedKeybindingsConfig }) {
  const [model, setModel] = useState("original");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
        ])}
        keybindings={keybindings}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "original", name: "Original model" },
                { slug: "target", name: "Target model" },
              ],
            ],
          ])
        }
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

it("keeps composition keys out of model selection and dismissal", async () => {
  await using screen = await render(<Picker />);
  await page.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await expect.element(page.getByRole("option", { name: /Target model/ })).toBeVisible();

  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ...nativeEvent,
        bubbles: true,
        cancelable: true,
      });
      await act(() => search.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(search).toBeVisible();
      await expect
        .element(screen.getByRole("status", { name: "Selected model" }))
        .toHaveTextContent("original");
    }
  }

  await userEvent.keyboard("{Enter}");
  await expect.element(search).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("locks background scroll on the owning pop-out window instead of the main window", async () => {
  const popout = window.open("about:blank", "", "popup,width=640,height=480");
  if (popout === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popout.close() };

  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popout}>
        <PortalContainerContext value={popout.document.body}>
          <Picker />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popout.document.body,
    ),
  );

  const trigger = popout.document.querySelector<HTMLButtonElement>(
    'button[aria-label="Choose model"]',
  );
  if (trigger === null) throw new Error("expected model picker trigger in pop-out");
  await act(() => trigger.click());
  const pickerContent = await vi.waitFor(() => {
    const node = popout.document.querySelector<HTMLElement>("[data-model-picker-content]");
    expect(node).not.toBeNull();
    return node!;
  });

  const PopoutWheelEvent = (popout as typeof window).WheelEvent;
  const wheel = (target: EventTarget, Wheel: typeof WheelEvent = PopoutWheelEvent) => {
    const event = new Wheel("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(wheel(popout.document.body)).toBe(true);
  expect(popout.document.body.style.overflow).toBe("hidden");
  expect(wheel(pickerContent)).toBe(false);
  expect(wheel(document.body, WheelEvent)).toBe(false);
  expect(document.body.style.overflow).not.toBe("hidden");

  await act(() => trigger.click());
  await vi.waitFor(() =>
    expect(popout.document.querySelector("[data-model-picker-content]")).toBeNull(),
  );
  expect(wheel(popout.document.body)).toBe(false);
  expect(popout.document.body.style.overflow).toBe("");
});

it("collapses effort-in-name models into one row and sends concrete variant slugs when effort changes", async () => {
  const instanceId = ProviderInstanceId.make("antigravity");
  const models = [
    {
      slug: "gemini-3.8-flash-low",
      name: "Gemini 3.8 Flash (Low)",
      isCustom: false,
      capabilities: {},
    },
    {
      slug: "gemini-3.8-flash-medium",
      name: "Gemini 3.8 Flash (Medium)",
      isCustom: false,
      capabilities: {},
    },
    {
      slug: "gemini-3.8-flash-high",
      name: "Gemini 3.8 Flash (High)",
      isCustom: false,
      capabilities: {},
    },
    {
      slug: "gemini-pro-agent",
      name: "Gemini 3.1 Pro (High)",
      isCustom: false,
      notice: "Leaves the plan soon",
      capabilities: {},
    },
    {
      slug: "gemini-3.1-pro-low",
      name: "Gemini 3.1 Pro (Low)",
      isCustom: false,
      capabilities: {},
    },
    {
      slug: "future-5-pro-low",
      name: "Future 5 Pro (Low)",
      isCustom: false,
      capabilities: {},
    },
    {
      slug: "future-5-pro-high",
      name: "Future 5 Pro (High)",
      isCustom: false,
      capabilities: {},
    },
    {
      slug: "claude-sonnet-4-6",
      name: "Claude Sonnet 4.6",
      isCustom: false,
      notice: "Uses twice the quota",
      capabilities: {},
    },
  ];
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models,
      slashCommands: [],
      skills: [],
    },
  ]);
  const modelChanges: string[] = [];
  const optionChanges: unknown[] = [];

  function NormalizedPicker() {
    const [model, setModel] = useState("gemini-3.8-flash-high");
    const [modelOptions, setModelOptions] = useState<ModelSelection["options"]>(undefined);
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={new Map([[instanceId, models]])}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_id, nextModel) => {
          modelChanges.push(nextModel);
          setModel(nextModel);
        }}
        effortColumn={
          <ComposerEffortColumn
            traits={{
              provider: ProviderDriverKind.make("antigravity"),
              instanceId,
              models,
              model,
              modelOptions,
              onModelOptionsChange: (next) => {
                optionChanges.push(next);
                setModelOptions(next);
              },
              onModelChange: (nextModel) => {
                modelChanges.push(nextModel);
                setModel(nextModel);
              },
            }}
          />
        }
      />
    );
  }

  await using screen = await render(<NormalizedPicker />);
  const trigger = screen.getByRole("button", { name: "Choose model" });
  await expect.element(trigger).toHaveTextContent("3.8 Flash");
  expect(trigger.element().textContent).not.toContain("(High)");

  await trigger.click();

  await vi.waitFor(() =>
    expect(
      page
        .getByRole("option")
        .elements()
        .map((row) => row.textContent?.trim()),
    ).toHaveLength(4),
  );
  const optionLabels = page
    .getByRole("option")
    .elements()
    .map((row) => row.textContent ?? "");
  expect(optionLabels.some((text) => text.includes("Gemini 3.8 Flash"))).toBe(true);
  expect(optionLabels.some((text) => text.includes("Gemini 3.1 Pro"))).toBe(true);
  expect(optionLabels.some((text) => text.includes("Future 5 Pro"))).toBe(true);
  expect(optionLabels.some((text) => text.includes("Claude Sonnet 4.6"))).toBe(true);
  expect(optionLabels.some((text) => text.includes("(Low)") || text.includes("(High)"))).toBe(
    false,
  );

  // A provider's notice survives, on a collapsed row and on one without variants.
  expect(optionLabels.find((text) => text.includes("Gemini 3.1 Pro"))).toContain(
    "Leaves the plan soon",
  );
  expect(optionLabels.find((text) => text.includes("Claude Sonnet 4.6"))).toContain(
    "Uses twice the quota",
  );

  // Switch effort for Gemini 3.8 Flash from High -> Low via docked ComposerEffortColumn
  await page.getByRole("radio", { name: "Low" }).click();
  expect(modelChanges).toEqual(["gemini-3.8-flash-low"]);
  expect(optionChanges).toEqual([]);

  // Select irregular Gemini 3.1 Pro group -> sends gemini-pro-agent (High default)
  await page.getByRole("option", { name: /Gemini 3\.1 Pro/ }).click();
  expect(modelChanges.at(-1)).toBe("gemini-pro-agent");
  await expect.element(trigger).toHaveTextContent("3.1 Pro");
  expect(trigger.element().textContent).not.toContain("(High)");

  // Switch Gemini 3.1 Pro effort from High -> Low -> sends gemini-3.1-pro-low
  await page.getByRole("radio", { name: "Low" }).click();
  expect(modelChanges.at(-1)).toBe("gemini-3.1-pro-low");

  // Re-clicking Gemini 3.1 Pro preserves the active Low variant instead of resetting to High
  await page.getByRole("option", { name: /Gemini 3\.1 Pro/ }).click();
  expect(modelChanges.at(-1)).toBe("gemini-3.1-pro-low");
  expect(optionChanges).toEqual([]);
});
