import { createFileRoute } from "@tanstack/react-router";
import { isEffortSliderTarget } from "../components/settings/effortSliderTarget";
import { ThreadsSettingsPanel } from "../components/settings/SettingsPanels";

export const Route = createFileRoute("/_chat/settings/threads")({
  validateSearch: (search: Record<string, unknown>) =>
    isEffortSliderTarget(search.effortSliderProvider)
      ? { effortSliderProvider: search.effortSliderProvider }
      : {},
  component: ThreadsSettingsPanel,
});
