import {
  searchableThreadGroups,
  threadGroupName,
  threadGroupSearch,
} from "@t3tools/client-runtime/state/thread-groups";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import * as Option from "effect/Option";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ThreadGroupIcon } from "../ProjectFavicon";
import { textDirection } from "~/textDirection";
import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { type ThreadGroup, sameThreadGroup } from "@t3tools/contracts/orchestrationV2";
import {
  GROUP_INSTRUCTIONS_LIMIT,
  GroupInstructionsText,
  canJoinThreadGroup,
} from "@t3tools/contracts/threadGroupInstructions";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { randomUUID } from "../../lib/utils";
import {
  readThreadShells,
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { groupMachinesAtom, saveGroupInstructions } from "../../state/groupInstructions";
import { environmentThreadShells, threadFamilies } from "../../state/threads";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

const GroupIconEditor = lazy(() => import("../ThreadGroupIconEditor"));

const searchableGroupsAtom = Atom.make((get) =>
  searchableThreadGroups(get(environmentThreadShells.listedThreadGroupsAtom)),
);
const EMPTY_SEARCHABLE_GROUPS_ATOM = Atom.make<Atom.Type<typeof searchableGroupsAtom>>([]);

const keyOf = (t: Thread) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id));
const validText = Schema.is(GroupInstructionsText);
// The server's row. The shown one already has the group a save in flight asks for.
function serverThread(get: <A>(atom: Atom.Atom<A>) => A, { environmentId, id }: Thread) {
  return get(threadFamilies.snapshotAtom(environmentId))?.threads.find((t) => t.id === id);
}

// A partially created group may be settled or still in flight. Respect a subsequent rename.
const createdGroupsAtom = Atom.family((created: readonly ThreadGroup[]) =>
  Atom.make((get) => {
    const previous = Option.getOrElse(get.self<readonly ThreadGroup[]>(), () => created);
    const environmentIds = [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))];
    return previous.map((group) => {
      const members = environmentIds.flatMap((id) =>
        (get(threadFamilies.snapshotAtom(id))?.threads ?? []).filter(
          (thread) => thread.archivedAt === null && thread.group?.id === group.id,
        ),
      );
      return (members.find((thread) => thread.group?.icon) ?? members[0])?.group ?? group;
    });
  }),
);

type PendingThread = { thread: Thread; conflict: boolean };

// The conflict can arrive before the shell update. Capture only the first move so a later
// change while the dialog is open still fails the next membership check.
const pendingThreadsAtom = Atom.family((failed: readonly PendingThread[]) =>
  Atom.make((get) => {
    const previous = Option.getOrElse(get.self<readonly PendingThread[]>(), () => failed);
    return previous.map((entry) => {
      if (!entry.conflict) return entry;
      const { thread } = entry;
      const current = serverThread(get, thread);
      // A missing row is not a move. It returns when the thread leaves the archive.
      if (
        !current ||
        (current.group?.id === thread.group?.id && current.group?.name === thread.group?.name)
      ) {
        return entry;
      }
      return { thread: { ...thread, group: current.group }, conflict: false };
    });
  }),
);

export function GroupEditor({
  group,
  initialThreads,
  onApply,
  close,
}: {
  group: ThreadGroup | undefined;
  initialThreads: readonly Thread[];
  onApply: (
    group: ThreadGroup,
    threads: readonly Thread[],
    copy: boolean,
  ) => Promise<readonly (PendingThread & { index: number })[]>;
  close: () => void;
}) {
  const gt = useGT();
  const machines = useAtomValue(groupMachinesAtom);
  const listedGroups = useAtomValue(group ? EMPTY_SEARCHABLE_GROUPS_ATOM : searchableGroupsAtom);
  const shells = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const projects = useProjects();
  const { activeThread, activeDraftThread, defaultProjectRef, handleNewThread } =
    useHandleNewThread();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  const [chosenId, setChosenId] = useState<ThreadGroup["id"]>();
  const [name, setName] = useState(group?.name ?? "");
  const [initialIcon] = useState<ThreadGroup["icon"]>(() =>
    group
      ? (group.icon ??
        readThreadShells().find((t) => t.group?.id === group.id && t.group.icon)?.group?.icon)
      : undefined,
  );
  const [icon, setIcon] = useState<ThreadGroup["icon"] | null>(initialIcon);
  const [newId] = useState(randomUUID);
  const [edited, setEdited] = useState<string>();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const [selected, setSelected] = useState(() => new Set(group ? [] : initialThreads.map(keyOf)));
  const [busy, setBusy] = useState(false);
  const [groups, setOfferedGroups] = useState(listedGroups);
  if (!busy && groups !== listedGroups) setOfferedGroups(listedGroups);
  const [failedThreads, setFailedThreads] = useState<readonly PendingThread[]>([]);
  const pending = useAtomValue(pendingThreadsAtom(failedThreads));
  const [created, setCreated] = useState<readonly ThreadGroup[]>([]);
  const retryGroups = useAtomValue(createdGroupsAtom(created));
  const available = new Set(machines.filter((m) => m.canGroup).map((m) => m.environmentId));
  const current = activeThread ?? activeDraftThread ?? defaultProjectRef;
  const eligible = projects.filter((p) => !p.archivedAt && available.has(p.environmentId));
  const project =
    eligible.find(
      (p) => p.id === current?.projectId && p.environmentId === current.environmentId,
    ) ?? eligible[0];
  const draftEnvironment =
    project?.environmentId ??
    machines.find((m) => m.canGroup && scratchWorkspaceRootFor(m.environmentId) !== null)
      ?.environmentId;
  const groupName = threadGroupName(name);
  const matchesSearch = threadGroupSearch(groupName ?? "");
  const existing =
    group ??
    groups.find((g) => g.group.id === chosenId)?.group ??
    groups.find((g) => g.lowercaseName === groupName?.toLowerCase())?.group ??
    retryGroups.find((g) => g.name === groupName);
  const joining = !!existing && !group;
  const members = existing ? readThreadShells().filter((t) => t.group?.id === existing.id) : [];
  const visibleShells = filterVisibleThreadListThreads(shells, { delegatedUnderParent });
  const visibleMemberCount = group
    ? visibleShells.filter((t) => t.group?.id === group.id).length
    : 0;
  const choices = visibleShells.filter(
    (t) =>
      available.has(t.environmentId) &&
      canJoinThreadGroup(t) &&
      (!existing || t.group?.id !== existing.id),
  );
  const snapshots = new Map(
    [...initialThreads, ...pending.map((entry) => entry.thread)].map((t) => [keyOf(t), t]),
  );
  const additions = choices
    .filter((t) => selected.has(keyOf(t)))
    .map((t) => snapshots.get(keyOf(t)) ?? t);
  const memberIds = new Set(members.map((t) => t.environmentId));
  const targets = new Set([...memberIds, ...additions.map((t) => t.environmentId)]);
  const draft = !group && !initialThreads.length && !additions.length;
  if (draft && draftEnvironment) targets.add(draftEnvironment);
  const affected = machines.filter((m) => targets.has(m.environmentId));
  const copies = affected.filter((m) => m.supported && m.online);
  const stored = existing
    ? copies
        .filter((m) => memberIds.has(m.environmentId) && m.instructions)
        .map((m) => m.instructions?.get(existing.id) ?? "")
    : [];
  const original = stored.find(Boolean) ?? "";
  const instructions = joining ? original : (edited ?? original);
  const canWrite = !joining && copies.some((m) => m.canWrite && (!existing || m.instructions));
  const mixed = !!group && new Set(stored).size > 1;
  const missing = affected.filter((m) => !m.canWrite || (existing && !m.instructions));
  const textValid = validText(instructions);
  const disabled =
    busy ||
    groupName === null ||
    (!!group && icon === null) ||
    !textValid ||
    (draft && !draftEnvironment) ||
    (!group && !draft && !additions.length) ||
    (!joining && edited !== undefined && !canWrite);
  const submit = async () => {
    if (disabled || groupName === null) return;
    setBusy(true);
    const target = joining
      ? existing
      : {
          id: group?.id ?? newId,
          name: groupName,
          ...(group && icon ? { icon } : {}),
        };
    const write = canWrite && (edited !== undefined || mixed || instructions !== "");
    if (write) {
      const saved = await saveGroupInstructions(target.id, instructions.trim(), targets);
      if (!saved) {
        setBusy(false);
        return;
      }
    }
    const initialGroup = group
      ? { id: group.id, name: group.name, ...(initialIcon ? { icon: initialIcon } : {}) }
      : undefined;
    const rename = initialGroup && !sameThreadGroup(target, initialGroup) ? members : [];
    if (rename.length || additions.length) {
      const targets = [...rename, ...additions];
      // A thread may move away and back while another server is still saving.
      const attempt = pendingThreadsAtom(
        !group ? targets.map((thread) => ({ thread, conflict: true })) : [],
      );
      // A new group can be renamed and hidden before the last server replies.
      const creating =
        !group &&
        targets.length > 1 &&
        target &&
        !groups.some((g) => g.group.id === target.id) &&
        !retryGroups.some((g) => g.id === target.id)
          ? createdGroupsAtom([target, ...retryGroups])
          : undefined;
      const releaseCreated = creating && appAtomRegistry.mount(creating);
      const release = appAtomRegistry.mount(attempt);
      const failed = await onApply(target, targets, !write);
      const duringSave = appAtomRegistry.get(attempt);
      const observed = creating && appAtomRegistry.get(creating);
      releaseCreated?.();
      release();
      if (failed?.length) {
        setSelected(new Set(failed.map(({ thread }) => keyOf(thread))));
        if (!group) {
          if (observed && failed.length < targets.length) setCreated(observed);
          setFailedThreads(
            failed.map((failure) => {
              const firstMove = duringSave[failure.index];
              if (!failure.conflict || !firstMove || firstMove.conflict) return failure;
              const { thread } = failure;
              const current = serverThread((atom) => appAtomRegistry.get(atom), thread);
              // Only a return to the submitted membership supersedes the first move.
              return current &&
                current.group?.id === thread.group?.id &&
                current.group?.name === thread.group?.name
                ? { thread, conflict: false }
                : firstMove;
            }),
          );
        }
        setBusy(false);
        return;
      }
    }
    if (draft && draftEnvironment) {
      const destination = project ?? (await openScratchProject(draftEnvironment));
      if (!destination) {
        setBusy(false);
        return;
      }
      await handleNewThread(scopeProjectRef(destination.environmentId, destination.id), {
        group: target,
      });
    }
    close();
  };
  const byProject = new Map(projects.map((p) => [`${p.environmentId}:${p.id}`, p.title]));
  const rows = choices
    .map((thread) => {
      const detail = [
        byProject.get(`${thread.environmentId}:${thread.projectId}`),
        machines.length > 1
          ? machines.find((m) => m.environmentId === thread.environmentId)?.label
          : null,
        thread.group?.name,
      ]
        .filter(Boolean)
        .join(", ");
      return { thread, detail, key: keyOf(thread) };
    })
    .filter(({ thread, detail }) =>
      `${thread.title} ${detail}`.toLowerCase().includes(query.trim().toLowerCase()),
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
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
                <ListTreeIcon className="size-4 text-icon-muted" />
                {group ? gt`Edit group` : gt`New group`}
              </span>
            </DialogTitle>
            {group ? (
              <DialogDescription>
                <T>Change the group's name, icon, and color.</T>
              </DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4 text-sm">
              {group ? (
                <fieldset
                  className="min-w-0"
                  disabled={busy || members.some((t) => !available.has(t.environmentId))}
                >
                  <Suspense fallback={<div className="h-[34rem]" />}>
                    <GroupIconEditor
                      name={name}
                      onNameChange={setName}
                      fallbackName={group.name}
                      icon={icon}
                      onIconChange={setIcon}
                      count={visibleMemberCount + additions.length}
                    />
                  </Suspense>
                </fieldset>
              ) : (
                <label className="grid gap-1.5 font-medium">
                  {gt`Group name`}
                  <Input
                    autoFocus
                    maxLength={80}
                    value={name}
                    disabled={busy}
                    placeholder={gt`Group name`}
                    onChange={(event) => {
                      setChosenId(undefined);
                      setName(event.target.value);
                    }}
                  />
                </label>
              )}
              {!group && groups.length > 0 && (
                <div className="flex max-h-36 flex-col overflow-y-auto">
                  {groups
                    .filter(
                      (g) =>
                        matchesSearch(g) &&
                        (draft || additions.some((t) => t.group?.id !== g.group.id)),
                    )
                    .map(({ group: candidate }) => (
                      <button
                        key={candidate.id}
                        type="button"
                        className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-left hover:bg-accent"
                        disabled={busy}
                        onClick={() => {
                          setChosenId(candidate.id);
                          setName(candidate.name);
                        }}
                      >
                        <ThreadGroupIcon
                          icon={candidate.icon}
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <span className="truncate" dir={textDirection(candidate.name)}>
                          {candidate.name}
                        </span>
                      </button>
                    ))}
                </div>
              )}
              {(copies.length > 0 || !!edited?.trim()) && (
                <div className="grid gap-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <label
                      className="font-medium"
                      htmlFor="group-instructions"
                    >{gt`Instructions`}</label>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {instructions.length} / {GROUP_INSTRUCTIONS_LIMIT}
                    </span>
                  </div>
                  <Textarea
                    id="group-instructions"
                    rows={3}
                    value={instructions}
                    maxLength={GROUP_INSTRUCTIONS_LIMIT}
                    disabled={busy || !canWrite}
                    aria-invalid={!textValid}
                    aria-describedby="group-hint"
                    onChange={(event) => setEdited(event.target.value)}
                  />
                  <p
                    id="group-hint"
                    className="text-xs text-muted-foreground"
                  >{gt`Every thread in this group follows these instructions.`}</p>
                  {!textValid && (
                    <p
                      role="alert"
                      className="text-xs text-destructive"
                    >{gt`Remove control characters from the instructions.`}</p>
                  )}
                  {mixed && (
                    <p className="text-xs text-warning-foreground">{gt`Instructions differ across machines. Save to all to use the text above.`}</p>
                  )}
                  {missing.length > 0 && (
                    <p className="text-xs text-muted-foreground">{gt`Cannot update instructions on ${{ machines: missing.map((m) => m.label).join(", ") }}.`}</p>
                  )}
                </div>
              )}
              {choices.length > 0 && (
                <div className="grid gap-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <label className="font-medium" htmlFor="group-search">{gt`Add threads`}</label>
                    <span className="text-xs text-muted-foreground tabular-nums">{gt`${{ count: additions.length }} selected`}</span>
                  </div>
                  <Input
                    type="search"
                    id="group-search"
                    size="sm"
                    value={query}
                    placeholder={gt`Search threads`}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setLimit(50);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.preventDefault();
                    }}
                  />
                  <div className="h-40 overflow-y-auto overscroll-contain rounded-lg border border-border p-1">
                    {rows.slice(0, limit).map(({ key, thread, detail }) => (
                      <label
                        key={key}
                        className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset has-data-checked:bg-accent/60"
                      >
                        <Checkbox
                          checked={selected.has(key)}
                          disabled={busy}
                          onCheckedChange={(checked) =>
                            setSelected((prev) => {
                              const next = new Set(prev);
                              if (checked) next.add(key);
                              else next.delete(key);
                              return next;
                            })
                          }
                        />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate">{thread.title}</span>
                          <span className="truncate text-xs text-muted-foreground">{detail}</span>
                        </span>
                      </label>
                    ))}
                    {!rows.length && (
                      <p className="py-5 text-center text-sm text-muted-foreground">{gt`No threads found`}</p>
                    )}
                    {rows.length > limit && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setLimit((n) => n + 50)}
                      >{gt`Show more`}</Button>
                    )}
                  </div>
                </div>
              )}
              {!group && (
                <div className="min-h-4 text-xs text-muted-foreground" aria-live="polite">
                  {draft
                    ? gt`A new draft will open in ${{ project: project?.title ?? gt`No project` }}.`
                    : null}
                </div>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={close}
            >{gt`Cancel`}</Button>
            <Button type="submit" disabled={disabled}>
              {group
                ? mixed
                  ? gt`Save to all`
                  : gt`Save`
                : joining
                  ? gt`Add to group`
                  : gt`Create group`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
