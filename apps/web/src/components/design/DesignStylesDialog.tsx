import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import type { DesignBoard, DesignStyleSet } from "@t3tools/contracts/design";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { DownloadIcon, PaletteIcon, RotateCcwIcon, SwatchBookIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { hexToHsv, type HsvColor, hsvToHex } from "~/lib/color";
import { cn } from "~/lib/utils";
import { canDesignCodeSyncAtom } from "~/state/design";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { ColorHueSlider, ColorSaturationValuePlane } from "../ui/color-picker";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { cssColorToHex } from "./designFormat.logic";
import {
  type CssVariable,
  cssVariables,
  diffCssVariables,
  iconGalleryDocument,
  importStylesFromCodeRequest,
  isCssColor,
  isSelfContainedCssValue,
  setCssVariable,
  styleSyncCodeRequest,
  svgSymbolIds,
} from "./designStyles.logic";

type StylesView = "variables" | "icons" | "code";

interface StyleDraft {
  readonly baseRevision: number;
  readonly css: string;
  readonly svg: string;
}

/** Opens the thread's shared style sets, where their colors, values, icons and code can be edited. */
export function DesignStylesButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly boards: ReadonlyArray<DesignBoard>;
  readonly canWrite: boolean;
  readonly onAttachRequest: (request: string) => void;
  /** Shows the name beside the icon, for places without a toolbar tooltip. */
  readonly labeled?: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const label = gt`Shared styles`;
  const { labeled, ...dialogProps } = props;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {labeled ? (
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <PaletteIcon />
          {label}
        </Button>
      ) : (
        <SharedTooltipTrigger
          label={label}
          render={
            <Button
              size="icon-xs"
              variant={open ? "secondary" : "ghost"}
              aria-label={label}
              onClick={() => setOpen(true)}
            />
          }
        >
          <PaletteIcon />
        </SharedTooltipTrigger>
      )}
      <DialogPopup className="sm:max-w-4xl">
        {open ? <DesignStyles {...dialogProps} onClose={() => setOpen(false)} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

/** The thread's style sets, refetched when a board changes: the agent saving a set bumps its boards. */
function useDesignStyleSets(threadRef: ScopedThreadRef, boards: ReadonlyArray<DesignBoard>) {
  const list = useAtomCommand(serverEnvironment.listDesignStyleSets, { reportFailure: false });
  const [state, setState] = useState<{
    readonly sets: ReadonlyArray<DesignStyleSet>;
    readonly codeSync: boolean;
  } | null>(null);
  const request = useRef(0);
  const { environmentId, threadId } = threadRef;

  const refresh = useEffectEvent(
    async (environment: typeof environmentId, thread: typeof threadId) => {
      const id = ++request.current;
      const result = await list({ environmentId: environment, input: { threadId: thread } });
      if (id !== request.current || isAtomCommandInterrupted(result)) return;
      setState((current) =>
        result._tag === "Success"
          ? { sets: result.value.sets, codeSync: result.value.codeSync === true }
          : (current ?? { sets: [], codeSync: false }),
      );
    },
  );

  const revisions = boards.map((board) => `${board.id}:${board.revision}`).join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- style sets live on the server
  useEffect(() => {
    void refresh(environmentId, threadId);
  }, [
    environmentId,
    threadId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a board's new revision may come from a saved set
    revisions,
  ]);

  const replace = (saved: DesignStyleSet) =>
    setState((current) =>
      current === null
        ? null
        : {
            ...current,
            sets: current.sets.map((candidate) =>
              candidate.name === saved.name ? saved : candidate,
            ),
          },
    );

  const setCodeSync = (codeSync: boolean) =>
    setState((current) => (current === null ? null : { ...current, codeSync }));

  return {
    sets: state?.sets ?? null,
    codeSync: state?.codeSync ?? false,
    setCodeSync,
    replace,
    refresh: () => void refresh(environmentId, threadId),
  };
}

function DesignStyles(props: {
  readonly threadRef: ScopedThreadRef;
  readonly boards: ReadonlyArray<DesignBoard>;
  readonly canWrite: boolean;
  readonly onAttachRequest: (request: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(useNowMinute());
  const { environmentId, threadId } = props.threadRef;
  const canCodeSync = useAtomValue(canDesignCodeSyncAtom(environmentId));
  const save = useAtomCommand(serverEnvironment.saveDesignStyleSet, { reportFailure: false });
  const saveCodeSync = useAtomCommand(serverEnvironment.setDesignCodeSync, {
    reportFailure: false,
  });
  const { sets, codeSync, setCodeSync, replace, refresh } = useDesignStyleSets(
    props.threadRef,
    props.boards,
  );
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, StyleDraft>>(new Map());
  const [view, setView] = useState<StylesView>("variables");
  const [saving, setSaving] = useState(false);
  const [togglingSync, setTogglingSync] = useState(false);

  if (sets === null) {
    return (
      <div className="flex h-96 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const set =
    sets.find((candidate) => candidate.name === selectedName) ??
    sets.find((candidate) => candidate.boardIds.length > 0) ??
    sets[0];

  const toggleCodeSync = async (enabled: boolean) => {
    setTogglingSync(true);
    const result = await saveCodeSync({
      environmentId,
      input: { threadId, enabled },
    });
    setTogglingSync(false);
    if (result._tag === "Success") {
      setCodeSync(result.value.enabled);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not update code sync`,
      description: error instanceof Error ? error.message : String(error),
    });
  };

  const importFromCode = () => {
    props.onAttachRequest(importStylesFromCodeRequest(set?.name));
    toastManager.add({
      type: "success",
      title: gt`Import request added to your message`,
      description: gt`Send it when you're ready.`,
    });
    props.onClose();
  };

  const codeSyncBar =
    canCodeSync || props.canWrite ? (
      <div className="mx-6 mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2">
        {canCodeSync ? (
          <label className="flex min-w-0 flex-1 items-center gap-2.5">
            <Switch
              size="sm"
              checked={codeSync}
              disabled={!props.canWrite || togglingSync || saving}
              onCheckedChange={(checked) => void toggleCodeSync(checked)}
            />
            <span className="flex min-w-0 flex-col">
              <span className="font-medium text-xs">{gt`Sync with code`}</span>
              <span className="text-muted-foreground text-xs">
                {gt`Keep shared styles and the project's design tokens matching.`}
              </span>
            </span>
          </label>
        ) : (
          <span />
        )}
        {props.canWrite ? (
          <Button size="xs" variant="outline" onClick={importFromCode}>
            <DownloadIcon />
            {gt`Import from code`}
          </Button>
        ) : null}
      </div>
    ) : null;

  if (set === undefined) {
    return (
      <div className="flex max-h-[min(44rem,calc(100dvh-2rem))] min-h-0 flex-col">
        <DialogHeader>
          <DialogTitle>{gt`Shared styles`}</DialogTitle>
          <DialogDescription>
            {gt`Colors, type and icons that boards share. A change here reaches every board using the set.`}
          </DialogDescription>
        </DialogHeader>
        {codeSyncBar}
        <Empty className="h-72">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SwatchBookIcon />
            </EmptyMedia>
            <EmptyTitle>{gt`No shared styles yet`}</EmptyTitle>
            <EmptyDescription>
              {gt`When boards should look alike, ask the agent to share their colors, type and icons. Each set it makes shows up here to edit.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const draft = drafts.get(set.name) ?? { baseRevision: set.revision, css: set.css, svg: set.svg };
  const stale = draft.baseRevision !== set.revision;
  const dirty = drafts.has(set.name);
  const readOnly = !props.canWrite || saving;
  const boardCount = set.boardIds.length;

  const updateDraft = (change: (current: StyleDraft) => StyleDraft) =>
    setDrafts((current) => {
      const base = current.get(set.name) ?? {
        baseRevision: set.revision,
        css: set.css,
        svg: set.svg,
      };
      return new Map(current).set(set.name, change(base));
    });

  const discard = () =>
    setDrafts((current) => {
      const next = new Map(current);
      next.delete(set.name);
      return next;
    });

  const submit = async () => {
    const previousCss = set.css;
    const nextCss = draft.css;
    setSaving(true);
    const result = await save({
      environmentId,
      input: {
        threadId,
        name: set.name,
        css: nextCss,
        svg: draft.svg,
        baseRevision: draft.baseRevision,
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      replace(result.value.set);
      discard();
      const syncOn = result.value.codeSync ?? codeSync;
      setCodeSync(syncOn);
      if (canCodeSync && syncOn && nextCss !== previousCss) {
        props.onAttachRequest(
          styleSyncCodeRequest({
            name: result.value.set.name,
            revision: result.value.set.revision,
            changes: diffCssVariables(previousCss, nextCss),
          }),
        );
        toastManager.add({
          type: "success",
          title: gt`Token update added to your message`,
          description: gt`Send it when you're ready.`,
        });
      } else {
        toastManager.add({ type: "success", title: gt`Styles saved` });
      }
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Styles not saved`,
      description: error instanceof Error ? error.message : String(error),
    });
    refresh();
  };

  return (
    <div className="flex max-h-[min(44rem,calc(100dvh-2rem))] min-h-0 flex-col">
      <DialogHeader>
        <DialogTitle>{gt`Shared styles`}</DialogTitle>
        <DialogDescription>
          {gt`Colors, type and icons that boards share. A change here reaches every board using the set.`}
        </DialogDescription>
      </DialogHeader>
      {codeSyncBar}
      <div className="flex min-h-0 flex-1 gap-4 px-6 pb-4 sm:min-h-96 max-sm:flex-col">
        <nav className="flex shrink-0 flex-col gap-0.5 sm:w-48 max-sm:flex-row max-sm:overflow-x-auto">
          {sets.map((candidate) => (
            <button
              key={candidate.name}
              type="button"
              aria-current={candidate.name === set.name || undefined}
              className="flex min-w-0 flex-col items-start gap-0.5 rounded-md px-2.5 py-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-current:bg-accent"
              onClick={() => setSelectedName(candidate.name)}
            >
              <span className="flex w-full items-center gap-1.5">
                <span className="min-w-0 truncate font-medium font-mono text-sm">
                  {candidate.name}
                </span>
                {drafts.has(candidate.name) ? (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-primary"
                    aria-label={gt`Unsaved changes`}
                  />
                ) : null}
              </span>
              <span className="text-muted-foreground text-xs">
                {candidate.boardIds.length === 1
                  ? gt`1 board`
                  : gt`${{ count: candidate.boardIds.length }} boards`}{" "}
                ({formatRelativeTimeLabel(candidate.updatedAt, m, now)})
              </span>
            </button>
          ))}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <div className="flex items-center gap-2">
            <ToggleGroup
              value={[view]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "variables" || value === "icons" || value === "code") setView(value);
              }}
            >
              <Toggle value="variables">{gt({
                context: "CSS custom properties",
              })`Variables`}</Toggle>
              <Toggle value="icons">{gt`Icons`}</Toggle>
              <Toggle value="code">{gt({ context: "CSS and SVG source" })`Code`}</Toggle>
            </ToggleGroup>
            <span className="ms-auto text-muted-foreground text-xs tabular-nums">
              {gt`Revision ${{ revision: set.revision }}`}
            </span>
          </div>
          {stale ? (
            <Alert variant="warning">
              <AlertTitle>{gt`The agent changed this set`}</AlertTitle>
              <AlertDescription>
                {gt`Your edits started from an older version. Load the latest to keep working on it.`}
              </AlertDescription>
              <AlertAction>
                <Button size="xs" variant="outline" onClick={discard}>
                  <RotateCcwIcon />
                  {gt`Load the latest`}
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {view === "variables" ? (
              <StyleVariables
                css={draft.css}
                savedCss={set.css}
                readOnly={readOnly}
                onChange={(css) => updateDraft((current) => ({ ...current, css }))}
              />
            ) : view === "icons" ? (
              <StyleIcons css={draft.css} svg={draft.svg} />
            ) : (
              <StyleCode
                css={draft.css}
                svg={draft.svg}
                readOnly={readOnly}
                onChange={(next) => updateDraft((current) => ({ ...current, ...next }))}
              />
            )}
          </div>
        </div>
      </div>
      {props.canWrite ? (
        <DialogFooter className="items-center">
          <p className="me-auto text-muted-foreground text-xs">
            {boardCount === 0
              ? gt`No board uses this set yet.`
              : boardCount === 1
                ? gt`Saving reloads the board that uses this set and clears its undo history.`
                : gt`Saving reloads the ${{ count: boardCount }} boards that use this set and clears their undo history.`}
          </p>
          <Button variant="ghost" disabled={!dirty || saving} onClick={discard}>
            {gt`Discard`}
          </Button>
          <Button
            disabled={!dirty || stale || saving || togglingSync}
            onClick={() => void submit()}
          >
            {saving ? <Spinner /> : null}
            {gt`Save styles`}
          </Button>
        </DialogFooter>
      ) : null}
    </div>
  );
}

function StyleVariables(props: {
  readonly css: string;
  readonly savedCss: string;
  readonly readOnly: boolean;
  readonly onChange: (css: string) => void;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState<{ index: number; value: string } | null>(null);
  const variables = cssVariables(props.css).map((variable, index) => ({ variable, index }));
  if (variables.length === 0) {
    return (
      <p className="py-10 text-center text-muted-foreground text-sm">
        {gt`This set has no CSS variables. Its rules are under Code.`}
      </p>
    );
  }
  const change = (variable: CssVariable, value: string) => {
    if (value !== variable.value) {
      props.onChange(setCssVariable(props.css, variable, value));
    }
  };
  // Grouped by the saved values, so a color being retyped keeps its row and focus.
  const savedColors = new Set(
    cssVariables(props.savedCss)
      .filter((variable) => isCssColor(variable.value))
      .map((variable) => variable.name),
  );
  const isColorRow = (variable: CssVariable) =>
    savedColors.has(variable.name) || isCssColor(variable.value);
  const colors = variables.filter((entry) => isColorRow(entry.variable));
  const others = variables.filter((entry) => !isColorRow(entry.variable));
  const row = (entry: { variable: CssVariable; index: number }, color: boolean) => (
    <li
      key={entry.index}
      className="grid grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,14rem)] items-center gap-2"
    >
      {!color ? (
        <span />
      ) : isCssColor(entry.variable.value) ? (
        <VariableColor
          name={entry.variable.name}
          value={entry.variable.value}
          readOnly={props.readOnly}
          onChange={(value) => change(entry.variable, value)}
        />
      ) : (
        <span className="block size-6 rounded-md border border-foreground/20 border-dashed" />
      )}
      <span className="truncate font-mono text-xs">{entry.variable.name}</span>
      <Input
        size="compact"
        aria-label={entry.variable.name}
        value={editing?.index === entry.index ? editing.value : entry.variable.value}
        readOnly={props.readOnly}
        spellCheck={false}
        aria-invalid={
          editing?.index === entry.index && !isSelfContainedCssValue(editing.value)
            ? true
            : undefined
        }
        onChange={(event) => {
          const { value } = event.target;
          setEditing({ index: entry.index, value });
          if (isSelfContainedCssValue(value)) change(entry.variable, value.trim());
        }}
        onBlur={() => setEditing(null)}
      />
    </li>
  );
  return (
    <div className="flex flex-col gap-4">
      {colors.length > 0 ? (
        <section className="flex flex-col gap-1.5">
          <h3 className="font-medium text-muted-foreground text-xs">{gt`Colors`}</h3>
          <ul className="flex flex-col gap-1">{colors.map((entry) => row(entry, true))}</ul>
        </section>
      ) : null}
      {others.length > 0 ? (
        <section className="flex flex-col gap-1.5">
          <h3 className="font-medium text-muted-foreground text-xs">
            {gt`Type, spacing and other values`}
          </h3>
          <ul className="flex flex-col gap-1">{others.map((entry) => row(entry, false))}</ul>
        </section>
      ) : null}
    </div>
  );
}

function VariableColor(props: {
  readonly name: string;
  readonly value: string;
  readonly readOnly: boolean;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const hex = () => cssColorToHex(props.value) ?? "#000000";
  const [draft, setDraft] = useState<HsvColor>(() => hexToHsv(hex()));
  // The drag's release reads the color it last moved to, which may not have rendered yet.
  const latest = useRef(draft);
  const move = (next: HsvColor) => {
    latest.current = next;
    setDraft(next);
  };
  const commit = () =>
    props.onChange(hsvToHex(latest.current.h, latest.current.s, latest.current.v));
  const swatch = (
    <span
      className="block size-6 rounded-md border border-foreground/20"
      style={{ backgroundColor: props.value }}
    />
  );
  if (props.readOnly) return swatch;
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) move(hexToHsv(hex()));
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={gt`Edit ${{ name: props.name }}`}
            className="cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        {swatch}
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="start" padding="compact" width="sm">
        <div className="flex flex-col gap-3">
          <ColorSaturationValuePlane
            label={props.name}
            value={draft}
            onChange={move}
            onInteractionEnd={commit}
          />
          <ColorHueSlider
            label={gt`${{ label: props.name }} hue`}
            value={draft.h}
            onChange={(h) => move({ ...latest.current, h })}
            onInteractionEnd={commit}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function StyleIcons(props: { readonly css: string; readonly svg: string }) {
  const gt = useGT();
  const count = svgSymbolIds(props.svg).length;
  if (count === 0) {
    return (
      <p className="py-10 text-center text-muted-foreground text-sm">
        {gt`This set has no icons. The agent adds them as SVG symbols when boards share icons.`}
      </p>
    );
  }
  return (
    <iframe
      title={gt`Icons in this set`}
      srcDoc={iconGalleryDocument(props.css, props.svg)}
      sandbox=""
      className="block h-72 w-full rounded-lg border bg-white"
    />
  );
}

function StyleCode(props: {
  readonly css: string;
  readonly svg: string;
  readonly readOnly: boolean;
  readonly onChange: (next: { css?: string; svg?: string }) => void;
}) {
  const gt = useGT();
  return (
    <div className={cn("flex flex-col gap-3 font-mono")}>
      <label className="flex flex-col gap-1.5">
        <span className="font-medium font-sans text-muted-foreground text-xs">CSS</span>
        <Textarea
          size="sm"
          rows={12}
          value={props.css}
          readOnly={props.readOnly}
          spellCheck={false}
          onChange={(event) => props.onChange({ css: event.target.value })}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="font-medium font-sans text-muted-foreground text-xs">
          {gt`SVG symbols`}
        </span>
        <Textarea
          size="sm"
          rows={6}
          value={props.svg}
          readOnly={props.readOnly}
          spellCheck={false}
          placeholder={gt`No icons`}
          onChange={(event) => props.onChange({ svg: event.target.value })}
        />
      </label>
    </div>
  );
}
