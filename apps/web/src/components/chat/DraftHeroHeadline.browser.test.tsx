import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("starting without a project moves focus to the newly mounted No project trigger", async () => {
  const scratchProjectId = ProjectId.make("project-scratch");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: scratchProjectId, title: "scratch" }],
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratchProjectId }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const emptyDraft = DraftId.make("draft-scratch-focus-empty");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), emptyDraft);

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${emptyDraft}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const startScratchButton = page.getByRole("button", { name: "or start without a project" });
  await expect.element(startScratchButton).toBeVisible();
  startScratchButton.element().focus();
  await userEvent.keyboard("{Enter}");

  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
  await vi.waitFor(() => {
    const trigger = document.querySelector<HTMLElement>("[data-draft-project-trigger]");
    expect(trigger?.textContent).toBe("No project");
    expect(document.activeElement).toBe(trigger);
  });
  await expect.element(page.getByRole("combobox", { name: "No project" })).toHaveFocus();
});

it("lays a right-to-left project name out right to left in the project tooltip", async () => {
  const rtlProjectId = ProjectId.make("project-rtl");
  const projectTitle = "مشروع لوحة التحكم الرئيسية (النسخة 2)";
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: rtlProjectId, title: projectTitle }],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const draftId = DraftId.make("draft-rtl-project-tooltip");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, rtlProjectId), draftId);

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const trigger = page.getByRole("combobox", { name: projectTitle });
  await expect.element(trigger).toBeVisible();
  await trigger.hover();

  const tooltip = page.getByText(projectTitle, { exact: true }).last();
  await vi.waitFor(() => {
    expect(tooltip.element().closest("[data-slot='tooltip-popup']")).not.toBeNull();
  });
  expect(tooltip.element().closest("[dir]")?.getAttribute("dir")).toBe("rtl");
});

it("blocks a full checkout pool, then opens the reserved clone when one frees up", async () => {
  await page.viewport(1250, 800);
  const key = "github.com/example/pool";
  const alpha = ProjectId.make("pool-alpha");
  const bravo = ProjectId.make("pool-bravo");
  const repositoryIdentity = {
    canonicalKey: key,
    displayName: "Pool project",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/example/pool.git",
    },
  };
  using _environment = installFakeEnvironment([], {
    checkoutPools: true,
    extraProjects: [
      { id: alpha, title: "alpha", repositoryIdentity },
      { id: bravo, title: "bravo", repositoryIdentity },
    ],
  });
  let ready = false;
  using _pool = answerRpc(WS_METHODS.projectsCheckoutPool, () =>
    Effect.succeed({
      selected: ready ? bravo : null,
      checkouts: [
        { projectId: alpha, state: "busy", titles: ["Unfinished work"] },
        { projectId: bravo, state: ready ? "ready" : "reserved", titles: [] },
      ],
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    checkoutPools: {
      [key]: { environmentId: ENVIRONMENT_ID, roots: ["/workspace/alpha", "/workspace/bravo"] },
    },
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draft = DraftId.make("draft-pool");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draft);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draft}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const pick = async () => {
    const trigger = await vi.waitFor(() => {
      const button = document.querySelector<HTMLElement>("[data-draft-project-trigger]");
      if (!button) throw new Error("Waiting for the draft project picker");
      return button;
    });
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("option", { name: /Pool project/ }));
  };
  await pick();
  await expect.element(page.getByText("Unfinished work")).toBeVisible();
  await expect.element(page.getByText("Reserved by a draft")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
  expect(useComposerDraftStore.getState().getDraftSession(draft)?.projectId).toBe(PROJECT_ID);
  ready = true;
  await pick();
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getDraftSessionByLogicalProjectKey(key)).toMatchObject({
      projectId: bravo,
      envMode: "local",
      checkoutPoolRoot: "/workspace/bravo",
    }),
  );
});
