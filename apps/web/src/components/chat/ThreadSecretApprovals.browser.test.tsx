import type { PendingDesktopSecretApproval } from "@t3tools/contracts/ipc";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import { ThreadSecretApprovals } from "./ThreadSecretApprovals";

it("opens the requesting thread's approval and keeps other threads' decisions separate", async () => {
  const first = {
    id: 1,
    kind: "allow" as const,
    threadId: "one",
    threadLabel: "First",
    message: "Use a secret from Personal?",
    detail: ["Requested for the build."],
    command: "build",
    threadNote: "Until restart.",
    answer: vi.fn(),
  };
  const second = { ...first, id: 2, threadId: "two", threadLabel: "Second", answer: vi.fn() };
  using _bridge = stubGlobal("desktopBridge", {
    onSecretApprovals: (listener: (requests: readonly PendingDesktopSecretApproval[]) => void) => {
      listener([first, second]);
      return () => {};
    },
  });
  await using screen = await render(<ThreadSecretApprovals threadId="one" />);
  await expect.element(screen.getByText("Review request from Second")).toBeVisible();
  await screen.getByRole("button", { name: "Allow once", exact: true }).click();
  expect(first.answer).toHaveBeenCalledWith("once");
  expect(second.answer).not.toHaveBeenCalled();
  await screen.rerender(<ThreadSecretApprovals threadId="two" />);
  await screen.getByRole("button", { name: "Deny" }).click();
  expect(second.answer).toHaveBeenCalledWith(false);
});

it("lists logins with the site's own first and answers with the clicked copy", async () => {
  vi.setSystemTime(1_000_000);
  onTestFinished(() => void vi.useRealTimers());
  const answer = vi.fn();
  const login = {
    title: "newrelic.com",
    username: "me@example.com",
    account: "Personal",
    websites: ["https://newrelic.com"],
  };
  const request: PendingDesktopSecretApproval = {
    id: 1,
    kind: "choose",
    threadId: "one",
    threadLabel: "First",
    message: "Choose a login for login.newrelic.com",
    detail: ["For codex."],
    origin: "https://login.newrelic.com",
    logins: [
      { ...login, id: "p/legacy", vault: "Legacy" },
      { ...login, id: "p/current", vault: "Current" },
      { ...login, id: "w/vip", title: "VIP", username: "", account: "Work", vault: "Employee" },
      {
        ...login,
        id: "p/exact",
        title: "New Relic",
        vault: "Current",
        websites: ["https://login.newrelic.com/login"],
      },
    ],
    expiresAt: 1_090_000,
    answer,
  };
  using _bridge = stubGlobal("desktopBridge", {
    onSecretApprovals: (listener: (requests: readonly PendingDesktopSecretApproval[]) => void) => {
      listener([request]);
      return () => {};
    },
  });
  await using screen = await render(<ThreadSecretApprovals threadId="one" />);
  await expect.element(screen.getByText("Choose a login for login.newrelic.com")).toBeVisible();
  await expect.element(screen.getByText("No username saved")).toBeVisible();
  await expect.element(screen.getByText("The agent waits 1:30")).toBeVisible();
  expect(
    screen
      .getByRole("button")
      .elements()
      .map((button) => button.textContent),
  ).toEqual([
    "New Relicme@example.comCurrent (Personal)",
    "newrelic.comme@example.comLegacy (Personal)",
    "newrelic.comme@example.comCurrent (Personal)",
    "VIPNo username savedEmployee (Work)",
    "Cancel",
  ]);
  await screen.getByRole("button", { name: /Legacy/ }).click();
  expect(answer).toHaveBeenCalledWith({ login: "p/legacy" });
});

it("offers only Cancel while logins are being found", async () => {
  const answer = vi.fn();
  const request: PendingDesktopSecretApproval = {
    id: 1,
    kind: "finding",
    threadId: "one",
    threadLabel: "First",
    message: "Finding logins for example.com",
    detail: ["Your password manager may ask you to approve Personal."],
    answer,
  };
  using _bridge = stubGlobal("desktopBridge", {
    onSecretApprovals: (listener: (requests: readonly PendingDesktopSecretApproval[]) => void) => {
      listener([request]);
      return () => {};
    },
  });
  await using screen = await render(<ThreadSecretApprovals threadId="one" />);
  await expect.element(screen.getByText("Finding logins for example.com")).toBeVisible();
  expect(screen.getByRole("button").elements()).toHaveLength(1);
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(answer).toHaveBeenCalledWith(false);
});
