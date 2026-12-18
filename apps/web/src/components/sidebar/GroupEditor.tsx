import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import {
  GROUP_INSTRUCTIONS_LIMIT,
  GroupInstructionsText,
  ThreadGroup,
  canJoinThreadGroup,
  sameThreadGroup,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { randomUUID } from "../../lib/utils";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "../../state/entities";
import { groupMachinesAtom, saveGroupInstructions } from "../../state/groupInstructions";
import { environmentThreadShells } from "../../state/threads";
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

const EMPTY_THREAD_GROUPS_ATOM = Atom.make<ReadonlyArray<ThreadGroup>>(Object.freeze([]));
const keyOf = (t: Thread) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id));
const validText = Schema.is(GroupInstructionsText);
const validName = Schema.is(ThreadGroup.fields.name);

export function GroupEditor({
  group,
  initialThreads,
  onApply,
  close,
}: {
  group: ThreadGroup | undefined;
  initialThreads: readonly Thread[];
  onApply: (group: ThreadGroup, threads: readonly Thread[], copy: boolean) => Promise<void>;
  close: () => void;
}) {
  const gt = useGT();
  const machines = useAtomValue(groupMachinesAtom);
  const listedGroups = useAtomValue(
    group ? EMPTY_THREAD_GROUPS_ATOM : environmentThreadShells.listedThreadGroupsAtom,
  );
  const shells = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const projects = useProjects();
  const { activeThread, activeDraftThread, defaultProjectRef, handleNewThread } =
    useHandleNewThread();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  const [name, setName] = useState(group?.name ?? "");
  const [initialIcon] = useState<ThreadGroup["icon"]>(() =>
    group
      ? (group.icon ?? shells.find((t) => t.group?.id === group.id && t.group.icon)?.group?.icon)
      : undefined,
  );
  const [icon, setIcon] = useState<ThreadGroup["icon"] | null>(initialIcon);
  const [newId] = useState(randomUUID);
  const [edited, setEdited] = useState<string>();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const [selected, setSelected] = useState(() => new Set(group ? [] : initialThreads.map(keyOf)));
  const [busy, setBusy] = useState(false);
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
  // Preserve Add to group's existing join-by-name behavior.
  const existing =
    group ??
    listedGroups.find((candidate) => candidate.name.toLowerCase() === name.trim().toLowerCase());
  const joining = !!existing && !group;
  const members = existing ? shells.filter((t) => t.group?.id === existing.id) : [];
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
  const additions = choices.filter((t) => selected.has(keyOf(t)));
  const memberIds = new Set(members.map((t) => t.environmentId));
  const targets = new Set([...memberIds, ...additions.map((t) => t.environmentId)]);
  const draft = !group && !additions.length;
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
    !validName(name.trim()) ||
    (!!group && icon === null) ||
    !textValid ||
    (draft && !draftEnvironment) ||
    (!joining && edited !== undefined && !canWrite);
  const submit = async () => {
    if (disabled) return;
    setBusy(true);
    const target = joining
      ? existing
      : {
          id: group?.id ?? newId,
          name: name.trim(),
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
    if (rename.length || additions.length) await onApply(target, [...rename, ...additions], !write);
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
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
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
