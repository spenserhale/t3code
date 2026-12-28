import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { AppRouter } from "../router";
import { type ThreadPopout, useThreadPopoutStore } from "../threadPopoutStore";
import { readOpenThread, showThread } from "./openThread";

const environmentId = EnvironmentId.make("environment");
const inMain = scopeThreadRef(environmentId, ThreadId.make("in-main"));
const inPopout = scopeThreadRef(environmentId, ThreadId.make("in-popout"));
const popout = {
  key: scopedThreadKey(inPopout),
  name: "popout-1",
  threadRef: inPopout,
} as ThreadPopout;

const navigate = vi.fn();
const router = {
  navigate,
  state: { location: { pathname: "/environment/in-main" }, matches: [{ params: inMain }] },
} as unknown as AppRouter;

afterEach(() => {
  useThreadPopoutStore.setState({ popouts: [], workingKey: null });
  vi.unstubAllGlobals();
  navigate.mockClear();
});

it("reads the thread of the window the user works in", () => {
  expect(readOpenThread(router)).toEqual(inMain);
  useThreadPopoutStore.setState({ popouts: [popout] });
  expect(readOpenThread(router)).toEqual(inMain);
  useThreadPopoutStore.setState({ workingKey: popout.key });
  expect(readOpenThread(router)).toEqual(inPopout);
});

it("shows a thread in its own window if it has one", () => {
  const desktopBridge = { revealWindow: vi.fn(), revealThreadPopout: vi.fn() };
  vi.stubGlobal("window", { desktopBridge });
  useThreadPopoutStore.setState({ popouts: [popout], workingKey: popout.key });

  showThread(router, inPopout);
  expect(desktopBridge.revealThreadPopout).toHaveBeenCalledWith("popout-1");
  expect(navigate).not.toHaveBeenCalled();

  showThread(router, inMain);
  expect(desktopBridge.revealWindow).toHaveBeenCalledOnce();
  expect(navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "environment", threadId: "in-main" },
  });
});
