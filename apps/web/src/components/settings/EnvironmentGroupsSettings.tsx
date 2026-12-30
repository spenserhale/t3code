import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { ENVIRONMENT_GROUP_NAME_MAX_LENGTH } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import type { EnvironmentPresentation } from "~/state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import type { EnvironmentGroup } from "./environmentGroups.logic";
import { isConnectedWithConfig } from "./scopedSettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { useSearchableSetting } from "./settingsSearch";
import { environmentGroupsOf } from "./useSettingsCopy";

type Environments = ReadonlyArray<EnvironmentPresentation>;

const canLead = (environment: EnvironmentPresentation) =>
  isConnectedWithConfig(environment) &&
  environment.serverConfig?.environment.capabilities.environmentGroup === true;

// The popup unmounts when closed, so each open starts from the group as it is now.
function EnvironmentGroupForm({
  group,
  groups,
  environments,
  onDone,
}: {
  readonly group: EnvironmentGroup | null;
  readonly groups: readonly EnvironmentGroup[];
  readonly environments: Environments;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const otherGroupOf = (id: EnvironmentId) =>
    groups.find(
      (candidate) => candidate.mainId !== group?.mainId && candidate.environmentIds.includes(id),
    );
  const leaders = environments.filter(
    (environment) => canLead(environment) && !otherGroupOf(environment.environmentId),
  );
  const [name, setName] = useState(group?.name ?? "");
  const [mainId, setMainId] = useState<EnvironmentId | null>(
    group?.mainId ?? leaders[0]?.environmentId ?? null,
  );
  const [picked, setPicked] = useState<ReadonlySet<EnvironmentId>>(
    new Set(group?.environmentIds ?? []),
  );
  const [busy, setBusy] = useState(false);
  const updateMain = useUpdateEnvironmentSettings(mainId);
  const updatePreviousMain = useUpdateEnvironmentSettings(group?.mainId ?? null);
  const labelOf = (id: EnvironmentId | null) => {
    const environment = environments.find((candidate) => candidate.environmentId === id);
    return environment ? settingsScopeEnvironmentLabel(environment, environments) : "";
  };
  const members = [...picked].filter((id) => id !== mainId);
  const canSave = !busy && name.trim().length > 0 && mainId !== null && members.length > 0;

  // A failure shows its own toast and leaves the dialog open.
  const save = (
    update: typeof updateMain,
    environmentGroup: { name: string; members: EnvironmentId[] } | null,
  ) =>
    new Promise<boolean>((resolve) =>
      update(
        { environmentGroup },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );
  const submit = async (change: () => Promise<boolean>) => {
    setBusy(true);
    const saved = await change();
    setBusy(false);
    if (saved) onDone();
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave) return;
        void submit(async () => {
          if (!(await save(updateMain, { name: name.trim(), members }))) return false;
          return group && group.mainId !== mainId ? save(updatePreviousMain, null) : true;
        });
      }}
    >
      <DialogHeader>
        <DialogTitle>{group ? gt`Edit environment group` : gt`New environment group`}</DialogTitle>
        <DialogDescription>
          <T>
            Environments in a group share their favorites, effort sliders and model picker tabs.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="environment-group-name">
              <T>Name</T>
            </Label>
            <Input
              id="environment-group-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={gt`Personal`}
              maxLength={ENVIRONMENT_GROUP_NAME_MAX_LENGTH}
              disabled={busy}
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <Label>
              <T>Main environment</T>
            </Label>
            <Select
              value={mainId}
              onValueChange={(value) => {
                if (value === null) return;
                // The one that led stays in the group as a member.
                if (mainId !== null && picked.size > 0) setPicked(new Set([...picked, mainId]));
                setMainId(value);
              }}
            >
              <SelectTrigger aria-label={gt`Main environment`} disabled={busy}>
                <SelectValue>{labelOf(mainId)}</SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {leaders.map(({ environmentId }) => (
                  <SelectItem key={environmentId} value={environmentId}>
                    {labelOf(environmentId)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">
              <T>Members</T>
            </legend>
            <ul className="divide-y divide-border/50 rounded-lg border border-border/50">
              {environments
                .filter(({ environmentId }) => environmentId !== mainId)
                .map((environment) => {
                  const { environmentId, serverConfig } = environment;
                  const other = otherGroupOf(environmentId);
                  const note = other
                    ? gt`In ${{ group: other.name }}`
                    : !isConnectedWithConfig(environment)
                      ? gt`Offline`
                      : serverConfig?.environment.capabilities.effortSlider === true
                        ? null
                        : gt`Favorites only`;
                  return (
                    <li key={environmentId}>
                      <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm has-data-disabled:cursor-default">
                        <Checkbox
                          checked={picked.has(environmentId) && !other}
                          disabled={busy || other !== undefined}
                          onCheckedChange={(checked) => {
                            const next = new Set(picked);
                            if (checked) next.add(environmentId);
                            else next.delete(environmentId);
                            setPicked(next);
                          }}
                        />
                        <EnvironmentMachineIcon
                          kind={resolveEnvironmentMachineKind(serverConfig)}
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <span dir="auto" className="min-w-0 flex-1 truncate">
                          {labelOf(environmentId)}
                        </span>
                        {note ? (
                          <span className="text-xs text-muted-foreground">{note}</span>
                        ) : null}
                      </label>
                    </li>
                  );
                })}
            </ul>
          </fieldset>
          {mainId !== null ? (
            <p className="text-xs text-muted-foreground">
              {gt`Members get ${{ main: labelOf(mainId) }}’s lists in place of their own. After that, a change on any of them reaches the whole group while this app is open.`}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        {group ? (
          <Button
            type="button"
            variant="destructive-outline"
            className="sm:me-auto"
            disabled={busy}
            onClick={() => void submit(() => save(updatePreviousMain, null))}
          >
            <T>Delete group</T>
          </Button>
        ) : null}
        <DialogClose render={<Button type="button" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" disabled={!canSave}>
          {busy ? gt`Saving…` : gt`Save`}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Lists the groups that share model lists, and edits them. */
export function EnvironmentGroupsSettings({ environments }: { environments: Environments }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const groups = environmentGroupsOf(environments);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<EnvironmentGroup | null>(null);
  if (environments.length < 2 && groups.length === 0) return null;
  const byId = new Map(environments.map((environment) => [environment.environmentId, environment]));
  const edit = (group: EnvironmentGroup | null) => {
    setEditing(group);
    setOpen(true);
  };

  return (
    <SettingsSection
      {...searchableSetting("environment-groups")}
      headerAction={
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={!environments.some(canLead)}
          onClick={() => edit(null)}
        >
          <T>New group</T>
        </Button>
      }
    >
      {groups.length === 0 ? (
        <SettingsRow
          title={gt`No groups`}
          description={gt`Group environments, such as Personal and Work, to keep favorites, effort sliders and model picker tabs the same within each group.`}
        />
      ) : (
        groups.map((group) => {
          const main = byId.get(group.mainId);
          const labels = group.environmentIds.map((id) => {
            const environment = byId.get(id);
            return environment
              ? settingsScopeEnvironmentLabel(environment, environments)
              : gt`Unknown environment`;
          });
          const offline = labels.filter((_, index) => {
            const environment = byId.get(group.environmentIds[index]!);
            return !environment || !isConnectedWithConfig(environment);
          });
          const mainOnline = main !== undefined && isConnectedWithConfig(main);
          return (
            <SettingsRow
              key={group.mainId}
              title={group.name}
              description={gt`Main: ${{ main: labels[0] }} · Members: ${{ members: labels.slice(1).join(", ") }}`}
              status={
                !mainOnline
                  ? gt`Paused until ${{ main: labels[0] }} connects.`
                  : offline.length > 0
                    ? gt`Waiting for ${{ environments: offline.join(", ") }} to connect.`
                    : undefined
              }
              control={
                <Button
                  size="xs"
                  variant="outline"
                  aria-label={gt`Edit ${{ group: group.name }}`}
                  disabled={!mainOnline}
                  onClick={() => edit(group)}
                >
                  <T>Edit</T>
                </Button>
              }
            />
          );
        })
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-md">
          <EnvironmentGroupForm
            group={editing}
            groups={groups}
            environments={environments}
            onDone={() => setOpen(false)}
          />
        </DialogPopup>
      </Dialog>
    </SettingsSection>
  );
}
