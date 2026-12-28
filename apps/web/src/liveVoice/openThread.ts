import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "../components/sidebar/mainAppLocation";
import type { AppRouter } from "../router";
import { revealThreadPopout, useThreadPopoutStore } from "../threadPopoutStore";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";

/** The thread the user is on: the pop-out they last worked in, or else the main window's. */
export function readOpenThread(router: AppRouter): ScopedThreadRef | null {
  const { popouts, workingKey } = useThreadPopoutStore.getState();
  const popout = popouts.find(({ key }) => key === workingKey);
  if (popout !== undefined) return popout.threadRef;
  const target = isAppModalPage(router.state.location.pathname)
    ? getAppModalReturnThreadTarget()
    : resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  return target?.kind === "server" ? target.threadRef : null;
}

/** Brings a thread up in its own window if it has one, or else in the main window. */
export function showThread(router: AppRouter, ref: ScopedThreadRef) {
  if (revealThreadPopout(ref)) return;
  void window.desktopBridge?.revealWindow();
  void router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(ref),
  });
}
