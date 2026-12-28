import { describe, expect, it, vi } from "vite-plus/test";
import { RegistryProvider } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { page, userEvent } from "vite-plus/test/browser";

import appCss from "../../index.css?inline";
import { render } from "../../../test/render";

const holder = vi.hoisted(() => ({
  view: { source: "none" } as unknown,
  environments: [] as unknown,
  setEnvironments: (() => {}) as (environments: unknown) => void,
  writeCentral: null as unknown as ReturnType<typeof vi.fn>,
  updateSettings: null as unknown as ReturnType<typeof vi.fn>,
  laptopSettings: null as unknown,
}));

vi.mock(import("~/state/presentation"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const presentation = (label: string) => ({
    entry: { target: { label } },
    connection: { phase: "connected" },
    serverConfig: {
      environment: { capabilities: { usagePriceOverrides: true, usageModelAliases: true } },
    },
  });
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationsAtom: Atom.make(
        new Map([
          ["central-box", presentation("Studio")],
          ["laptop", presentation("Laptop")],
        ]),
      ) as never,
    },
  };
});
vi.mock(import("~/state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const settings = Atom.make({
    usagePriceOverrides: {
      "priced-model": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 4 },
    },
    usageModelAliases: {},
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: ((id: string) =>
        id === "laptop" && holder.laptopSettings ? holder.laptopSettings : settings) as never,
    },
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const actual = await original();
  const session = Atom.make(
    AsyncResult.success({ authenticated: true, scopes: ["settings:write"] }),
  );
  return {
    ...actual,
    readEnvironmentScope: (() => true) as never,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (() => session) as never,
    },
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => holder.updateSettings) as never,
}));
vi.mock(import("~/state/central"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  return {
    ...actual,
    centralEnvironment: {
      ...actual.centralEnvironment,
      environmentsAtom: Atom.make((get) => {
        holder.setEnvironments = (environments) => get.setSelf(environments);
        return holder.environments;
      }) as never,
    },
    useCentralView: (() => holder.view) as never,
    useWriteCentral: (() => holder.writeCentral) as never,
  };
});

import { UsagePriceOverrides } from "./UsagePriceOverrides";

const emptyState = { lastPulledAt: null, lastError: null };
const centralView = {
  source: "central",
  environmentId: "central-box",
  state: {
    ...emptyState,
    role: "central",
    central: null,
    documents: {
      defaults: {
        revision: 1,
        updatedAt: "2026-12-02T10:00:00.000Z",
        value: {
          usagePriceOverrides: {
            "priced-model": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 4 },
          },
        },
      },
    },
  },
};
const copyView = {
  source: "copy",
  environmentId: "laptop",
  central: { environmentId: "central-box", label: "Studio" },
  state: {
    ...emptyState,
    role: "follower",
    central: { environmentId: "central-box", label: "Studio" },
    documents: {},
  },
  asOf: null,
};

const editInputPrice = async () => {
  const input = page.getByLabelText("Input price for priced-model");
  await userEvent.clear(input);
  await userEvent.type(input, "2");
};

// Without the app stylesheet the dialog is unpositioned and its inert layer covers the footer.
const renderPrices = async () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  const screen = await render(
    // A fresh registry, so prices read by an earlier test do not outlive it.
    <RegistryProvider>
      <UsagePriceOverrides
        usage={[]}
        initialSelectedEnvironmentIds={null}
        onOpenChange={() => {}}
      />
    </RegistryProvider>,
  );
  return {
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      style.remove();
    },
  };
};

const arrange = (
  view: unknown,
  write: () => Promise<unknown> = async () => ({ status: "saved" }),
  update: (input: { environmentId: string }) => Promise<unknown> = async () => ({
    _tag: "Success",
  }),
) => {
  holder.view = view;
  holder.environments = [];
  holder.laptopSettings = null;
  holder.writeCentral = vi.fn(write);
  holder.updateSettings = vi.fn(update);
};

// Studio is central, and Laptop follows it while keeping its own output price.
const arrangeFollower = () => {
  holder.environments = [
    { environmentId: "central-box", state: centralView.state },
    { environmentId: "laptop", state: copyView.state },
  ];
  holder.laptopSettings = Atom.make({
    usagePriceOverrides: {
      "priced-model": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 3 },
    },
    usageModelAliases: {},
  });
};

const laptopPatch = (input: number, output: number) => ({
  environmentId: "laptop",
  input: {
    patch: {
      usagePriceOverrides: {
        "priced-model": expect.objectContaining({
          inputCostPerMillionTokens: input,
          outputCostPerMillionTokens: output,
        }),
      },
    },
  },
});

const emptyCentralView = {
  ...centralView,
  state: { ...centralView.state, documents: {} },
};

describe("UsagePriceOverrides with a central server", () => {
  it("saves All environments as central's defaults, then on each machine", async () => {
    arrange(centralView);
    await using _screen = await renderPrices();
    await editInputPrice();
    await expect
      .element(page.getByText("Changes apply to all environments, as defaults on Studio"))
      .toBeVisible();
    await page.getByRole("button", { name: "Save changes" }).click();

    await vi.waitFor(() => expect(holder.updateSettings).toHaveBeenCalledTimes(2));
    expect(holder.writeCentral).toHaveBeenCalledWith("defaults", {
      usagePriceOverrides: {
        "priced-model": expect.objectContaining({
          inputCostPerMillionTokens: 2,
          outputCostPerMillionTokens: 4,
        }),
      },
    });
    // Central first, so that no machine is written when central refuses.
    expect(holder.writeCentral.mock.invocationCallOrder[0]).toBeLessThan(
      holder.updateSettings.mock.invocationCallOrder[0]!,
    );
    await expect.element(page.getByText("Studio defaults", { exact: true })).toBeVisible();
  });

  it("asks for central while only a copy of it is reachable", async () => {
    arrange(copyView);
    await using _screen = await renderPrices();
    await editInputPrice();
    await expect
      .element(page.getByText("Connect to Studio to change prices for all environments."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("writes no machine when central refuses, and offers a retry", async () => {
    arrange(centralView, async () => ({ status: "failed", error: "Too large" }));
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();

    await expect.element(page.getByText("Not saved · Too large")).toBeVisible();
    await expect
      .element(page.getByText("Not saved · Studio defaults did not save.").first())
      .toBeVisible();
    expect(holder.updateSettings).not.toHaveBeenCalled();
    await expect.element(page.getByRole("button", { name: "Retry failed saves" })).toBeEnabled();
  });

  it("starts central's price from what the machines show", async () => {
    arrange(emptyCentralView);
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();

    await vi.waitFor(() => expect(holder.updateSettings).toHaveBeenCalledTimes(2));
    expect(holder.writeCentral).toHaveBeenCalledWith("defaults", {
      usagePriceOverrides: {
        "priced-model": expect.objectContaining({
          inputCostPerMillionTokens: 2,
          outputCostPerMillionTokens: 4,
        }),
      },
    });
  });

  it("writes central again, then the machines, when a retry follows a central failure", async () => {
    let calls = 0;
    arrange(centralView, async () =>
      ++calls === 1 ? { status: "failed", error: "Too large" } : { status: "saved" },
    );
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("button", { name: "Retry failed saves" }).click();

    await vi.waitFor(() => expect(holder.updateSettings).toHaveBeenCalledTimes(2));
    expect(holder.writeCentral).toHaveBeenCalledTimes(2);
    expect(holder.writeCentral.mock.invocationCallOrder[1]).toBeLessThan(
      holder.updateSettings.mock.invocationCallOrder[0]!,
    );
  });

  it("retries only the machine that failed once central has saved", async () => {
    let failLaptop = true;
    arrange(
      centralView,
      async () => ({ status: "saved" }),
      async ({ environmentId }) => {
        if (environmentId === "laptop" && failLaptop) {
          failLaptop = false;
          return { _tag: "Failure" };
        }
        return { _tag: "Success" };
      },
    );
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("button", { name: "Retry failed saves" }).click();

    await vi.waitFor(() => expect(holder.updateSettings).toHaveBeenCalledTimes(3));
    expect(holder.updateSettings.mock.calls[2]![0]).toMatchObject({ environmentId: "laptop" });
    expect(holder.writeCentral).toHaveBeenCalledTimes(1);
  });

  it("says following machines still sync central's prices while a machine awaits a retry", async () => {
    arrange(centralView, undefined, async ({ environmentId }) =>
      environmentId === "laptop" ? { _tag: "Failure" } : { _tag: "Success" },
    );
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();

    await expect
      .element(
        page.getByText(
          "Machines that follow Studio get the new prices at their next sync, unless they have their own.",
        ),
      )
      .toBeVisible();
  });

  it("blocks Save while central holds prices this version cannot read", async () => {
    arrange({
      ...centralView,
      state: {
        ...centralView.state,
        documents: {
          defaults: {
            revision: 1,
            updatedAt: "2026-12-02T10:00:00.000Z",
            value: { usagePriceOverrides: { odd: { inputCostPerMillionTokens: "free" } } },
          },
        },
      },
    });
    await using _screen = await renderPrices();
    await editInputPrice();
    await expect
      .element(page.getByText("This version cannot read some prices saved on Studio."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("retries only the machine when central saved and then only a copy is visible", async () => {
    let failLaptop = true;
    arrange(
      centralView,
      async () => {
        holder.view = copyView;
        return { status: "saved" };
      },
      async ({ environmentId }) => {
        if (environmentId === "laptop" && failLaptop) {
          failLaptop = false;
          return { _tag: "Failure" };
        }
        return { _tag: "Success" };
      },
    );
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.element(page.getByRole("button", { name: "Retry failed saves" })).toBeEnabled();
    await expect
      .element(page.getByText("Retry saves to the environments that failed."))
      .toBeVisible();
    await page.getByRole("button", { name: "Retry failed saves" }).click();

    await vi.waitFor(() => expect(holder.updateSettings).toHaveBeenCalledTimes(3));
    expect(holder.updateSettings.mock.calls[2]![0]).toMatchObject({ environmentId: "laptop" });
    expect(holder.writeCentral).toHaveBeenCalledTimes(1);
  });

  it("blocks Retry while central is gone after it failed", async () => {
    arrange(centralView, async () => {
      holder.view = copyView;
      return { status: "failed", error: "Too large" };
    });
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();

    await expect.element(page.getByRole("button", { name: "Retry failed saves" })).toBeDisabled();
    await expect
      .element(page.getByText("Connect to Studio to change prices for all environments."))
      .toBeVisible();
    expect(holder.updateSettings).not.toHaveBeenCalled();
  });

  it("does not write central when a machines-only save is retried after central connects", async () => {
    let failLaptop = true;
    arrange(
      { source: "none" },
      async () => ({ status: "saved" }),
      async ({ environmentId }) => {
        if (environmentId === "laptop" && failLaptop) {
          failLaptop = false;
          holder.view = centralView;
          return { _tag: "Failure" };
        }
        return { _tag: "Success" };
      },
    );
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("button", { name: "Retry failed saves" }).click();

    await vi.waitFor(() => expect(holder.updateSettings).toHaveBeenCalledTimes(3));
    expect(holder.updateSettings.mock.calls[2]![0]).toMatchObject({ environmentId: "laptop" });
    expect(holder.writeCentral).not.toHaveBeenCalled();
  });

  it("shows central's own check on the row before Save", async () => {
    arrange(emptyCentralView);
    // The machines disagree on output, so the table shows it as Mixed and central has no value.
    holder.laptopSettings = Atom.make({
      usagePriceOverrides: {
        "priced-model": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 8 },
      },
      usageModelAliases: {},
    });
    await using _screen = await renderPrices();
    await editInputPrice();
    // A missing price is only flagged once focus leaves its row.
    await page.getByRole("heading", { name: "Custom model prices" }).click();
    await expect.element(page.getByText("Output is required on Studio defaults.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("gives a machine that follows central the new default in place of its own price", async () => {
    arrange(centralView);
    arrangeFollower();
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();

    await vi.waitFor(() => expect(holder.updateSettings).toHaveBeenCalledTimes(2));
    expect(holder.updateSettings).toHaveBeenCalledWith(laptopPatch(2, 4));
  });

  it("retries a machine that follows central with the change central saved", async () => {
    let failLaptop = true;
    arrange(centralView, undefined, async ({ environmentId }) => {
      if (environmentId === "laptop" && failLaptop) {
        failLaptop = false;
        return { _tag: "Failure" };
      }
      return { _tag: "Success" };
    });
    arrangeFollower();
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("button", { name: "Retry failed saves" }).click();

    await vi.waitFor(() => expect(holder.updateSettings).toHaveBeenCalledTimes(3));
    expect(holder.updateSettings.mock.calls[2]![0]).toEqual(laptopPatch(2, 4));
    expect(holder.writeCentral).toHaveBeenCalledTimes(1);
  });

  it("retries a follower with central's change even when it is missing from the list at Retry", async () => {
    let failLaptop = true;
    arrange(centralView, undefined, async ({ environmentId }) => {
      if (environmentId === "laptop" && failLaptop) {
        failLaptop = false;
        // As when the laptop reconnects and has not yet said again that it follows central.
        holder.setEnvironments([{ environmentId: "central-box", state: centralView.state }]);
        return { _tag: "Failure" };
      }
      return { _tag: "Success" };
    });
    arrangeFollower();
    await using _screen = await renderPrices();
    await editInputPrice();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("button", { name: "Retry failed saves" }).click();

    await vi.waitFor(() => expect(holder.updateSettings).toHaveBeenCalledTimes(3));
    expect(holder.updateSettings.mock.calls[2]![0]).toEqual(laptopPatch(2, 4));
  });
});
