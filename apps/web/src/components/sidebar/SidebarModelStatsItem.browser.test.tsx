import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { useModelStats, useModelStatsAvailable } from "../../hooks/useModelStats";
import { SidebarMenu, SidebarProvider } from "../ui/sidebar";
import { SidebarModelStatsItem } from "./SidebarModelStatsItem";

vi.mock("../../hooks/useModelStats", () => ({
  useModelStatsAvailable: vi.fn(() => false),
  useModelStats: vi.fn(() => ({ snapshot: null, status: "loading" })),
}));

const footer = () => (
  <SidebarProvider>
    <SidebarMenu>
      <SidebarModelStatsItem />
    </SidebarMenu>
  </SidebarProvider>
);

it("renders nothing when the server offers no model scores", async () => {
  vi.mocked(useModelStatsAvailable).mockReturnValue(false);
  await using screen = await render(footer());
  expect(screen.container.querySelector("li")).toBeNull();
  expect(useModelStats).not.toHaveBeenCalled();
});

it("fetches only once opened and stays enabled after closing", async () => {
  vi.mocked(useModelStatsAvailable).mockReturnValue(true);
  vi.mocked(useModelStats).mockClear();
  await using screen = await render(footer());
  const button = screen.getByRole("button", { name: "Model scores" });
  await expect.element(button).toBeVisible();
  expect(vi.mocked(useModelStats).mock.calls.every(([options]) => !options.enabled)).toBe(true);

  await userEvent.click(button);
  await expect.element(page.getByRole("dialog", { name: "Model scores" })).toBeVisible();
  expect(vi.mocked(useModelStats).mock.lastCall?.[0]).toEqual({ enabled: true });

  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog", { name: "Model scores" })).not.toBeInTheDocument();
  expect(vi.mocked(useModelStats).mock.lastCall?.[0]).toEqual({ enabled: true });
});
