import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { ModelStatsSettings } from "./ModelStatsSettings";

vi.mock("../../hooks/useModelStats", () => ({ useModelStatsAvailable: () => true }));

it("writes the picker switch to the client setting", async () => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, modelStatsInPicker: false });
  await using screen = await render(<ModelStatsSettings />);
  const toggle = screen.getByRole("switch", { name: "Show model scores in the model picker" });
  await userEvent.click(toggle);
  await vi.waitFor(() => expect(getClientSettings().modelStatsInPicker).toBe(true));
  await expect.element(toggle).toBeChecked();
});
