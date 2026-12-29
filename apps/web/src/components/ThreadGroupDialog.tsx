import { GroupEditor } from "./sidebar/GroupEditor";
import { copyGroupInstructions } from "../state/groupInstructions";
import { randomUUID } from "../lib/utils";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { canJoinThreadGroup } from "@t3tools/contracts/threadGroupInstructions";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { T, useGT, useMessages } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "../state/entities";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { Button } from "./ui/button";
import { DialogWindow } from "./DialogWindow";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import { toastManager } from "./ui/toast";

type Thread = EnvironmentThreadShell;
type Request =
  | { kind: "add"; threads: readonly Thread[] }
  | { kind: "rename" | "dissolve"; threads: readonly Thread[]; group: ThreadGroup };

const useRequest = create<{ request: (Request & { key: string }) | null }>(() => ({
  request: null,
}));
export function openThreadGroupDialog(request: Request) {
  useRequest.setState({ request: { ...request, key: randomUUID() } });
}

export function ThreadGroupDialogHost() {
  const request = useRequest((s) => s.request);
  if (!request) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <ThreadGroupDialog request={request} close={close} />
    </DialogWindow>
  );
}

type GroupChange = { readonly thread: Thread; readonly group: ThreadGroup | null };

/** The changes that take each grouped thread out of its group. */
export function ungrouped(threads: readonly Thread[]): GroupChange[] {
  return threads.flatMap((thread) => (thread.group ? [{ thread, group: null }] : []));
}

/**
 * The groups a menu offers for `threads`, by name: each unsettled group that does not hold all
 * of them.
 * Null when a thread's machine has Thread groups off, so the menu has no group items.
 */
export function joinableGroups(threads: readonly Thread[]): ThreadGroup[] | null {
  if (
    !threads.every(
      (thread) =>
        canJoinThreadGroup(thread) && readEnvironmentThreadGroupsEnabled(thread.environmentId),
    )
  )
    return null;
  return appAtomRegistry
    .get(environmentThreadShells.listedThreadGroupsAtom)
    .filter((group) => threads.some((thread) => thread.group?.id !== group.id));
}

/**
 * Moves threads into or out of groups, each on its own environment. A thread that changed group
 * since the caller read it keeps its newer group. Returns the failed threads and their errors.
 */
export function useSetThreadGroups() {
  const gt = useGT();
  const m = useMessages();
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  return async (changes: readonly GroupChange[], copy = true) => {
    const destination = changes[0]?.group;
    if (copy && destination) {
      await copyGroupInstructions(
        destination.id,
        changes.map(({ thread }) => thread.environmentId),
      );
    }
    const results = await Promise.all(
      changes.map(({ thread, group }) =>
        setGroup({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, group, expectedGroup: thread.group ?? null },
        }),
      ),
    );
    const failed = changes.flatMap(({ thread }, index) => {
      const result = results[index];
      if (result?._tag !== "Failure") return [];
      const error = squashAtomCommandFailure(result);
      const conflict =
        error instanceof Error && error.message.startsWith("The thread group changed.");
      const message = thrownErrorMessage(error, m) ?? gt`Check the connection and try again.`;
      return [{ index, thread, conflict, message }];
    });
    if (failed.length > 0) {
      const conflict = failed.find((failure) => failure.conflict);
      const other = failed.find((failure) => !failure.conflict);
      toastManager.add({
        type: "error",
        title: gt`Some threads could not be updated`,
        description: [conflict?.message, other?.message].filter(Boolean).join(" "),
      });
    }
    return failed;
  };
}

function ThreadGroupDialog({ request, close }: { request: Request; close: () => void }) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const setGroups = useSetThreadGroups();
  if (request.kind !== "dissolve") {
    return (
      <GroupEditor
        group={request.kind === "rename" ? request.group : undefined}
        initialThreads={request.threads}
        close={close}
        onApply={(nextGroup, targets, copy) =>
          setGroups(
            targets.map((thread) => ({ thread, group: nextGroup })),
            copy,
          )
        }
      />
    );
  }
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    const failed = await setGroups(
      ungrouped(readThreadShells().filter((thread) => thread.group?.id === request.group.id)),
    );
    if (failed.length === 0) {
      close();
      return;
    }
    setBusy(false);
  };
  const title = gt`Ungroup threads`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <ListTreeIcon className="size-4" />
                {title}
              </span>
            </DialogTitle>
            <DialogDescription>
              <T>Threads stay in their current lists.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={busy}>
              {title}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
