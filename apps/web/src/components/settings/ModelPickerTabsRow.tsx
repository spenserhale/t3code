import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ProviderDefaultModelSelection,
  ServerSettingsPatch,
  UnifiedSettings,
} from "@t3tools/contracts/settings";
import { orderModelPickerTabs } from "@t3tools/shared/modelPickerTabs";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  modelPickerTabIdOfKey,
  moveTabId,
  narrowToSubscription,
  savedTabDefault,
  tabDefaultPatch,
} from "../chat/modelPickerTabs";
import { type ModelPickerSidebarTab, subProviderTabTitle } from "../chat/ModelPickerSidebar";
import type { ModelEsque } from "../chat/providerIconUtils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SubProviderIcon } from "../chat/SubProviderIcon";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { DefaultModelPicker } from "./ProviderDefaultModelControl";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Arranges the model picker's provider tabs and sets what each opens with. */
export function ModelPickerTabsRow(props: {
  /** Every tab this environment has, hidden ones included, in stock order. */
  tabs: ReadonlyArray<ModelPickerSidebarTab>;
  settings: UnifiedSettings;
  modelOptions: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  environmentId: EnvironmentId | null;
  /** Said instead of the list where the tabs cannot be arranged. */
  notice: string | null;
  mixed: boolean;
  disabled: boolean;
  getModelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  onChange: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { settings, onChange } = props;
  const { order, hidden = [] } = settings.modelPickerTabs ?? {};
  const tabs = orderModelPickerTabs(props.tabs, (tab) => modelPickerTabIdOfKey(tab.key), order);
  const ids = tabs.map((tab) => modelPickerTabIdOfKey(tab.key));
  const splitInstanceIds = new Set(
    tabs.flatMap((tab) => (tab.kind === "subProvider" ? [tab.entry.instanceId] : [])),
  );
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const move = (from: number, to: number) =>
    onChange({ setModelPickerTabs: { order: [...moveTabId(ids, order, from, to)] } });
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over === null || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from !== -1 && to !== -1) move(from, to);
  };

  return (
    <SettingsRow
      mixed={props.mixed}
      {...searchableSetting("model-picker-tabs")}
      description={gt`The order of the provider tabs in the model picker, which ones it shows, and the model each one selects when you switch to it. Models of a hidden tab stay in Favorites and search.`}
      resetAction={
        !props.disabled && props.notice === null && (order?.length || hidden.length) ? (
          <SettingResetButton
            ariaLabel={gt`Reset tab order and show every tab`}
            onClick={() => onChange({ setModelPickerTabs: { order: [], hidden: [] } })}
          />
        ) : null
      }
    >
      {props.notice !== null ? (
        <p className="px-2 pb-2 text-xs text-muted-foreground">{props.notice}</p>
      ) : (
        <>
          {props.mixed ? (
            <p className="px-2 pb-1 text-xs text-muted-foreground">
              <T>
                The selected environments arrange their tabs differently. A change here applies to
                each of them.
              </T>
            </p>
          ) : null}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis, restrictToParentElement]}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={ids} strategy={verticalListSortingStrategy}>
              <ol aria-label={gt`Model picker tabs`} className="pb-2">
                {tabs.map((tab, index) => {
                  const id = ids[index]!;
                  const { entry } = tab;
                  const name =
                    tab.kind === "subProvider"
                      ? subProviderTabTitle(tab.subProviderLabel, entry.displayName)
                      : splitInstanceIds.has(entry.instanceId)
                        ? gt`All ${{ provider: entry.displayName }} models`
                        : entry.displayName;
                  const shown = !hidden.includes(id);
                  const options = props.modelOptions.get(entry.instanceId) ?? [];
                  const narrowed =
                    tab.kind === "subProvider"
                      ? narrowToSubscription(entry, options, tab.subProviderKey)
                      : { entry, options };
                  const selection = savedTabDefault(
                    settings,
                    settings.providerModelPreferences,
                    id,
                  );
                  const setDefault = (next: ProviderDefaultModelSelection | null) =>
                    onChange(tabDefaultPatch(id, next));
                  return (
                    <TabRow
                      key={id}
                      id={id}
                      name={name}
                      icon={<TabIcon tab={tab} />}
                      shown={shown}
                      first={index === 0}
                      last={index === tabs.length - 1}
                      disabled={props.disabled}
                      onMove={(steps) => move(index, index + steps)}
                      onShownChange={(next) =>
                        onChange({
                          setModelPickerTabs: {
                            hidden: next ? hidden.filter((tabId) => tabId !== id) : [...hidden, id],
                          },
                        })
                      }
                    >
                      {narrowed.options.length > 0 ? (
                        <DefaultModelPicker
                          environmentId={props.environmentId}
                          entry={narrowed.entry}
                          options={narrowed.options}
                          selection={selection}
                          label={gt`${{ tab: name }} opens with`}
                          placeholder={gt`Opens with…`}
                          disabled={props.disabled}
                          getModelDisabledReason={props.getModelDisabledReason}
                          onChange={setDefault}
                        />
                      ) : null}
                      {selection !== null && !props.disabled ? (
                        <SettingResetButton
                          ariaLabel={gt`Stop selecting a model for ${{ tab: name }}`}
                          onClick={() => setDefault(null)}
                        />
                      ) : null}
                    </TabRow>
                  );
                })}
              </ol>
            </SortableContext>
          </DndContext>
        </>
      )}
    </SettingsRow>
  );
}

function TabIcon({ tab }: { tab: ModelPickerSidebarTab }) {
  const { entry } = tab;
  return tab.kind === "subProvider" ? (
    <SubProviderIcon
      subProviderKey={tab.subProviderKey}
      subProviderLabel={tab.subProviderLabel}
      driverKind={entry.driverKind}
      harnessDisplayName={entry.displayName}
      harnessAccentColor={entry.accentColor}
      acpRegistryAgentId={entry.acpRegistryAgentId}
      acpRegistryIconUrl={entry.acpRegistryIconUrl}
      showHarnessBadge={false}
      className="size-4 shrink-0"
      iconClassName="size-4"
    />
  ) : (
    <ProviderInstanceIcon
      driverKind={entry.driverKind}
      displayName={entry.displayName}
      accentColor={entry.accentColor}
      acpRegistryAgentId={entry.acpRegistryAgentId}
      acpRegistryIconUrl={entry.acpRegistryIconUrl}
      className="size-4 shrink-0"
      iconClassName="size-4"
    />
  );
}

function TabRow(props: {
  id: string;
  name: string;
  icon: ReactNode;
  shown: boolean;
  first: boolean;
  last: boolean;
  disabled: boolean;
  onMove: (steps: -1 | 1) => void;
  onShownChange: (shown: boolean) => void;
  /** The tab's "opens with" control. */
  children: ReactNode;
}) {
  const gt = useGT();
  const { name } = props;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: props.id, disabled: props.disabled });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-2 py-1 hover:bg-muted/30",
        isDragging && "relative z-10 bg-background shadow-md",
      )}
    >
      <span
        ref={setActivatorNodeRef}
        {...listeners}
        aria-hidden
        className="flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
      >
        <GripVerticalIcon className="size-3.5" />
      </span>
      <span className={cn("flex min-w-32 flex-1 items-center gap-2", !props.shown && "opacity-50")}>
        {props.icon}
        <span className="truncate text-sm">{name}</span>
      </span>
      <span className="flex items-center gap-1">{props.children}</span>
      <span className="flex shrink-0 items-center gap-1">
        <Button
          size="icon-micro"
          variant="ghost-muted"
          disabled={props.disabled || props.first}
          aria-label={gt`Move ${{ name }} up`}
          onClick={() => props.onMove(-1)}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          size="icon-micro"
          variant="ghost-muted"
          disabled={props.disabled || props.last}
          aria-label={gt`Move ${{ name }} down`}
          onClick={() => props.onMove(1)}
        >
          <ArrowDownIcon />
        </Button>
        <Switch
          size="sm"
          checked={props.shown}
          disabled={props.disabled}
          aria-label={gt`Show the ${{ tab: name }} tab`}
          onCheckedChange={(next) => props.onShownChange(Boolean(next))}
        />
      </span>
    </li>
  );
}
