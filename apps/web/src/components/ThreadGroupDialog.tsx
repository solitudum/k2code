import { GroupEditor } from "./sidebar/GroupEditor";
import { copyGroupInstructions } from "../state/groupInstructions";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { canJoinThreadGroup, type ThreadGroup } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

import {
  readEnvironmentThreadGroupsEnabled,
  readThreadShells,
  useThreadShells,
} from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { Button } from "./ui/button";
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

const useRequest = create<{ request: Request | null }>(() => ({ request: null }));
export function openThreadGroupDialog(request: Request) {
  useRequest.setState({ request });
}

function close() {
  useRequest.setState({ request: null });
}

export function ThreadGroupDialogHost() {
  const request = useRequest((s) => s.request);
  return request ? <ThreadGroupDialog request={request} /> : null;
}

type GroupChange = { readonly thread: Thread; readonly group: ThreadGroup | null };

/** The changes that take each grouped thread out of its group. */
export function ungrouped(threads: readonly Thread[]): GroupChange[] {
  return threads.flatMap((thread) => (thread.group ? [{ thread, group: null }] : []));
}

/**
 * The groups a menu offers for `threads`, by name: each group that does not hold all of them.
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
  return [...threadGroups(filterVisibleThreadListThreads(readThreadShells())).values()]
    .map((members) => members[0]!.group!)
    .filter((group) => threads.some((thread) => thread.group?.id !== group.id))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/**
 * Moves threads into or out of groups, each on its own environment. A thread that changed group
 * since the caller read it keeps its newer group.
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
    const failed = results.find((result) => result._tag === "Failure");
    if (failed) {
      toastManager.add({
        type: "error",
        title: gt`Some threads could not be updated`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(failed), m) ??
          gt`Check the connection and try again.`,
      });
    }
  };
}

function ThreadGroupDialog({ request }: { request: Request }) {
  const gt = useGT();
  const shells = useThreadShells();
  const [busy, setBusy] = useState(false);
  const setGroups = useSetThreadGroups();
  if (request.kind !== "dissolve") {
    return (
      <GroupEditor
        group={request.kind === "rename" ? request.group : undefined}
        initialThreads={request.threads}
        close={close}
        onApply={(group, targets, copy) =>
          setGroups(
            targets.map((thread) => ({ thread, group })),
            copy,
          )
        }
      />
    );
  }
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    await setGroups(ungrouped(shells.filter((t) => t.group?.id === request.group.id)));
    close();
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
