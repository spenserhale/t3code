import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenRouterAlias, OpenRouterRoute } from "@t3tools/contracts/openRouterRoutes";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { openRouterEnvironment } from "~/state/openRouter";
import { render } from "../../../test/render";
import { OpenRouterRoutesDialog } from "./OpenRouterRoutesDialog";

const environmentId = EnvironmentId.make("laptop");
const instanceId = ProviderInstanceId.make("opencode");
const modelId = "deepseek/deepseek-v4.1";

const route = (
  tag: string,
  cacheReadPrice: number,
  rest?: Partial<OpenRouterRoute>,
): OpenRouterRoute => ({
  tag,
  providerName: tag,
  inputPrice: 0.1,
  outputPrice: 0.4,
  cacheReadPrice,
  zeroDataRetention: true,
  tools: true,
  ...rest,
});
const alias: OpenRouterAlias = {
  id: "deepseek-coding",
  name: "DeepSeek Coding",
  modelId,
  routes: ["cheap", "retired"],
  zeroDataRetention: true,
};

const ROUTES = [
  route("cheap", 0.002),
  route("near", 0.003),
  route("dear", 0.05),
  route("logs", 0.001, { zeroDataRetention: false }),
  route("quick", 0.09, { inputPrice: 0.01, outputPrice: 0.01 }),
];

/** The dialog against a server that answers with these names and accepts every save. */
async function open(
  aliases: ReadonlyArray<OpenRouterAlias>,
  props?: Partial<ComponentProps<typeof OpenRouterRoutesDialog>>,
) {
  await using stack = new AsyncDisposableStack();
  const registry = stack.adopt(
    AtomRegistry.make({
      initialValues: [
        [
          openRouterEnvironment.routes({ environmentId, input: { instanceId, modelId } }),
          AsyncResult.success({ modelId, modelName: "DeepSeek: DeepSeek V4.1", routes: ROUTES }),
        ],
        [
          openRouterEnvironment.aliases({ environmentId, input: { instanceId } }),
          AsyncResult.success({ aliases, configPath: "opencode.json", turnedOff: false }),
        ],
      ],
    }),
    (owned) => owned.dispose(),
  );
  const run = stack.use(
    vi
      .spyOn(openRouterEnvironment.saveAlias, "run")
      .mockReturnValue(Effect.succeed({ aliases, listed: true })),
  );
  stack.use(
    await render(
      <RegistryContext.Provider value={registry}>
        <OpenRouterRoutesDialog
          environmentId={environmentId}
          instanceId={instanceId}
          models={[{ slug: `openrouter/${modelId}`, name: "DeepSeek V4.1" }]}
          target={{ modelId, alias: null }}
          onClose={() => {}}
          {...props}
        />
      </RegistryContext.Provider>,
    ),
  );
  const owned = stack.move();
  return {
    saved: () => run.mock.calls.map(([, target]) => target.input),
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

it("pins the providers a preset suggests, and up to three of the user's own", async () => {
  const onSaved = vi.fn();
  await using dialog = await open([], { onSaved });
  const box = (name: string) => page.getByRole("checkbox", { name, exact: false });
  await expect.element(box("cheap")).toBeChecked();
  await expect.element(box("near")).toBeChecked();
  await expect.element(box("dear")).not.toBeChecked();
  await expect.element(box("logs")).not.toBeInTheDocument();

  // A preset brings its own providers and name.
  await page.getByRole("button", { name: "Quick tasks" }).click();
  await expect.element(box("quick")).toBeChecked();
  await expect.element(box("cheap")).not.toBeChecked();
  await expect.element(page.getByLabelText("Model name")).toHaveValue("deepseek-single");

  await page.getByRole("button", { name: "Coding" }).click();
  await page.getByRole("checkbox", { name: "Zero data retention only" }).click();
  await expect.element(box("logs")).toBeChecked();
  await expect.element(box("dear")).toBeDisabled();
  await box("near").click();
  await box("dear").click();
  await page.getByRole("button", { name: "Save and use" }).click();
  await vi.waitFor(() => expect(onSaved).toHaveBeenCalledWith("deepseek-coding", true));
  expect(dialog.saved()).toEqual([
    {
      instanceId: "opencode",
      id: "deepseek-coding",
      name: "DeepSeek V4.1 Coding",
      modelId,
      routes: ["logs", "cheap", "dear"],
      zeroDataRetention: false,
    },
  ]);
});

it("renames a saved name, leaving out a provider OpenRouter dropped", async () => {
  await using dialog = await open([alias, { ...alias, id: "taken" }], {
    target: { modelId, alias },
  });
  await expect.element(page.getByText("OpenRouter no longer lists retired.")).toBeVisible();

  const id = page.getByLabelText("Model name");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await userEvent.fill(id, "taken");
  await expect
    .element(page.getByText("OpenCode already has a model with this name."))
    .toBeVisible();
  await expect.element(save).toBeDisabled();
  await userEvent.fill(id, "deepseek-daily");
  await save.click();
  await vi.waitFor(() =>
    expect(dialog.saved()).toMatchObject([
      { previousId: "deepseek-coding", id: "deepseek-daily", routes: ["cheap"] },
    ]),
  );
});
