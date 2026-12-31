import { describe, expect, it } from "vite-plus/test";
import type { ProviderOptionDescriptor, ProviderOptionSelection } from "@t3tools/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { getComposerProviderState, getComposerReasoningStep } from "./composerProviderState";

const PROVIDER: ProviderDriverKind = ProviderDriverKind.make("codex");
const MODEL = "test-model";

function selectDescriptor(
  id: string,
  options: ReadonlyArray<{ id: string; label: string; isDefault?: boolean }>,
  promptInjectedValues?: ReadonlyArray<string>,
): Extract<ProviderOptionDescriptor, { type: "select" }> {
  const defaultId = options.find((option) => option.isDefault)?.id;
  return {
    id,
    label: id,
    type: "select",
    options: [...options],
    ...(defaultId ? { currentValue: defaultId } : {}),
    ...(promptInjectedValues && promptInjectedValues.length > 0
      ? { promptInjectedValues: [...promptInjectedValues] }
      : {}),
  };
}

function booleanDescriptor(
  id: string,
  currentValue?: boolean,
): Extract<ProviderOptionDescriptor, { type: "boolean" }> {
  return {
    id,
    label: id,
    type: "boolean",
    ...(typeof currentValue === "boolean" ? { currentValue } : {}),
  };
}

function modelWith(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): ReadonlyArray<ServerProviderModel> {
  return [
    { slug: MODEL, name: MODEL, isCustom: false, capabilities: { optionDescriptors: descriptors } },
  ];
}

function selections(
  ...entries: Array<[string, string | boolean]>
): ReadonlyArray<ProviderOptionSelection> {
  return entries.map(([id, value]) => ({ id, value }));
}

describe("getComposerProviderState", () => {
  it("uses descriptor defaults for display without dispatching them as overrides", () => {
    const state = getComposerProviderState({
      provider: PROVIDER,
      model: MODEL,
      models: modelWith([
        selectDescriptor("effort", [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
        ]),
      ]),
      modelOptions: undefined,
    });

    expect(state).toEqual({
      provider: PROVIDER,
      promptEffort: "high",
      modelOptionsForDispatch: undefined,
    });
  });

  it("preserves selections that match defaults so deepMerge can overwrite prior state", () => {
    const state = getComposerProviderState({
      provider: PROVIDER,
      model: MODEL,
      models: modelWith([
        selectDescriptor("effort", [{ id: "high", label: "High", isDefault: true }]),
        booleanDescriptor("fastMode"),
      ]),
      modelOptions: selections(["effort", "high"], ["fastMode", false]),
    });

    expect(state.modelOptionsForDispatch).toEqual(
      selections(["effort", "high"], ["fastMode", false]),
    );
  });

  it("drops selections for descriptors the model does not declare", () => {
    const state = getComposerProviderState({
      provider: PROVIDER,
      model: MODEL,
      models: modelWith([booleanDescriptor("thinking")]),
      modelOptions: selections(["effort", "max"], ["thinking", false]),
    });

    expect(state).toEqual({
      provider: PROVIDER,
      promptEffort: null,
      modelOptionsForDispatch: selections(["thinking", false]),
    });
  });

  it.each([
    {
      driver: "opencode",
      model: "opencode/kimi-k3",
      catalogModel: "opencode/big-pickle",
      options: selections(["variant", "max"], ["agent", "build"]),
    },
  ])(
    "preserves explicit $driver options when the selected model is absent from the catalog",
    ({ driver, model, catalogModel, options }) => {
      const state = getComposerProviderState({
        provider: ProviderDriverKind.make(driver),
        model,
        models: [{ slug: catalogModel, name: catalogModel, isCustom: false, capabilities: {} }],
        modelOptions: options,
      });

      expect(state.modelOptionsForDispatch).toEqual(options);
    },
  );

  it("defaults fastMode to false when the provider reports true but the user has not selected it", () => {
    const state = getComposerProviderState({
      provider: ProviderDriverKind.make("cursor"),
      model: MODEL,
      models: modelWith([booleanDescriptor("fastMode", true)]),
      modelOptions: undefined,
    });

    expect(state.modelOptionsForDispatch).toEqual(selections(["fastMode", false]));
  });
});

describe("getComposerReasoningStep", () => {
  const LEVELS = [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
    { id: "persistent", label: "Persistent" },
  ];
  const INSTANCE = ProviderInstanceId.make("codex");

  function step(input: Partial<Parameters<typeof getComposerReasoningStep>[0]>) {
    return getComposerReasoningStep({
      provider: PROVIDER,
      instanceId: INSTANCE,
      model: MODEL,
      models: modelWith([selectDescriptor("reasoningEffort", LEVELS)]),
      modelOptions: undefined,
      prompt: "Fix the bug",
      cursor: 0,
      direction: 1,
      ...input,
    });
  }

  it("walks the catalog order, wrapping at both ends and keeping the other traits", () => {
    const models = modelWith([
      selectDescriptor("contextWindow", [
        { id: "200k", label: "200k", isDefault: true },
        { id: "1m", label: "1M" },
      ]),
      selectDescriptor("reasoningEffort", LEVELS),
    ]);
    for (const [from, direction, to] of [
      ["low", -1, "persistent"],
      ["low", 1, "medium"],
      ["high", 1, "persistent"],
      ["persistent", 1, "low"],
      ["high", -1, "medium"],
    ] as const) {
      expect(
        step({
          models,
          modelOptions: selections(["contextWindow", "1m"], ["reasoningEffort", from]),
          direction,
        }),
        `${from} by ${direction}`,
      ).toStrictEqual({
        prompt: "Fix the bug",
        cursor: 0,
        modelOptions: selections(["contextWindow", "1m"], ["reasoningEffort", to]),
      });
    }
  });

  it("cycles effort-in-name models by returning nextModelSlug without leaking synthetic options", () => {
    const antigravityInstance = ProviderInstanceId.make("antigravity");
    const antigravityModels: ReadonlyArray<ServerProviderModel> = [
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
        capabilities: {},
      },
      {
        slug: "gemini-3.1-pro-low",
        name: "Gemini 3.1 Pro (Low)",
        isCustom: false,
        capabilities: {},
      },
    ];

    const stepVariant = (model: string, direction: 1 | -1 = 1) =>
      getComposerReasoningStep({
        provider: ProviderDriverKind.make("antigravity"),
        instanceId: antigravityInstance,
        model,
        models: antigravityModels,
        modelOptions: undefined,
        prompt: "",
        cursor: 0,
        direction,
      });

    expect(stepVariant("gemini-3.8-flash-low", 1)).toEqual({
      prompt: "",
      cursor: 0,
      modelOptions: [],
      nextModelSlug: "gemini-3.8-flash-medium",
    });
    expect(stepVariant("gemini-3.8-flash-medium", 1)).toEqual({
      prompt: "",
      cursor: 0,
      modelOptions: [],
      nextModelSlug: "gemini-3.8-flash-high",
    });
    expect(stepVariant("gemini-3.8-flash-high", 1)).toEqual({
      prompt: "",
      cursor: 0,
      modelOptions: [],
      nextModelSlug: "gemini-3.8-flash-low",
    });
    expect(stepVariant("gemini-pro-agent", -1)).toEqual({
      prompt: "",
      cursor: 0,
      modelOptions: [],
      nextModelSlug: "gemini-3.1-pro-low",
    });
    expect(stepVariant("gemini-3.1-pro-low", 1)).toEqual({
      prompt: "",
      cursor: 0,
      modelOptions: [],
      nextModelSlug: "gemini-pro-agent",
    });

    const state = getComposerProviderState({
      provider: ProviderDriverKind.make("antigravity"),
      model: "gemini-3.8-flash-high",
      models: antigravityModels,
      modelOptions: [{ id: "__effortVariant__", value: "high" }],
    });
    expect(state.modelOptionsForDispatch).toBeUndefined();
  });
});
