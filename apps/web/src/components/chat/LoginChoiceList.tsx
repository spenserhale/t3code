import type { PendingDesktopSecretApproval } from "@t3tools/contracts/ipc";
import type { PreviewLoginChoice } from "@t3tools/contracts/previewLogin";
import { T, useGT } from "gt-react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { Button } from "../ui/button";
import { groupLoginChoices } from "./loginChoiceGroups";

type LoginChoiceRequest = Extract<PendingDesktopSecretApproval, { readonly kind: "choose" }>;

function TimeLeft({ expiresAt }: { expiresAt: number }) {
  const gt = useGT();
  const seconds = Math.max(0, Math.ceil((expiresAt - useNowSecond()) / 1000));
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <span className="text-muted-foreground tabular-nums">{gt`The agent waits ${{ time }}`}</span>
  );
}

/** The saved logins an agent's sign-in could use. One click picks one. */
export function LoginChoiceList({ request }: { request: LoginChoiceRequest }) {
  const gt = useGT();
  const severalAccounts = new Set(request.logins.map(({ account }) => account)).size > 1;
  const placeOf = ({ account, vault }: PreviewLoginChoice) =>
    vault && account && severalAccounts ? `${vault} (${account})` : (vault ?? account);

  return (
    <>
      <div className="-mx-1.5">
        {groupLoginChoices(request.origin, request.logins).map(({ host, logins }) => (
          <div key={host} role="group" aria-label={host}>
            <p className="px-2 pt-2 pb-1 text-xs text-muted-foreground">
              {host ? gt`Saved for ${{ host }}` : gt`Other logins`}
            </p>
            {logins.map((login) => (
              <button
                key={login.id}
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-4 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => request.answer({ login: login.id })}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{login.title}</span>
                  <span className="block truncate text-muted-foreground">
                    {login.username ||
                      (login.username === undefined
                        ? gt`Username unavailable`
                        : gt`No username saved`)}
                  </span>
                </span>
                <span className="max-w-2/5 shrink-0 text-right text-muted-foreground">
                  {placeOf(login)}
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="sticky bottom-0 -mx-3 -mb-3 flex items-center justify-between gap-3 rounded-b-xl border-t border-border bg-card px-3 py-2">
        <TimeLeft expiresAt={request.expiresAt} />
        <Button size="sm" variant="outline" onClick={() => request.answer(false)}>
          <T>Cancel</T>
        </Button>
      </div>
    </>
  );
}
