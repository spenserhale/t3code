import { T, useGT } from "gt-react";
import { closePoolDialog, usePoolDialog } from "../lib/checkoutPool";
import { DialogWindow } from "./DialogWindow";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";

export function CheckoutPoolDialog() {
  const gt = useGT();
  const request = usePoolDialog((state) => state.request);
  if (!request) return null;
  const { label, rows } = request.status;
  return (
    <DialogWindow onWindowClosed={() => closePoolDialog()}>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) closePoolDialog();
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt`No available checkouts for ${{ project: label }}`}</DialogTitle>
            <DialogDescription>
              <T>
                Settle or archive finished threads, then try again. Sharing a busy checkout lets
                both threads change the same files.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {rows.length === 0 ? (
              <T>No pool members are connected. Check project settings.</T>
            ) : null}
            <div className="divide-y">
              {rows.map(({ project, state, titles }) => (
                <div key={project.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="break-all font-mono text-xs">{project.workspaceRoot}</div>
                    <div className="whitespace-pre-line break-words text-xs text-muted-foreground">
                      {state === "busy"
                        ? titles.join("\n")
                        : state === "reserved"
                          ? gt`Reserved by a draft`
                          : gt`Unavailable`}
                    </div>
                  </div>
                  {state === "busy" ? (
                    <Button size="sm" variant="outline" onClick={() => closePoolDialog(project)}>
                      <T>Share checkout</T>
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => closePoolDialog()}>
              <T>Cancel</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </DialogWindow>
  );
}
