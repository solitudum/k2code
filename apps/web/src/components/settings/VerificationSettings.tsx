import * as SecureRandom from "effect/crypto/SecureRandom";
import { useAtomValue } from "@effect/atom-react";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  StandardsSnapshot,
  StandardsSaveInput,
  StandardsProfile,
} from "@t3tools/contracts/standards";
import {
  type VerificationPolicy,
  type VerificationCheck,
  verificationPresets,
} from "@t3tools/contracts/verification";
import {
  blankCheck,
  emptyPolicy,
  standardsPrompt,
  presetLabel,
} from "@t3tools/client-runtime/state/threads";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogPopup,
  DialogDescription,
} from "../ui/dialog";

type Change = Extract<StandardsSaveInput["change"], { type: "configure" }>;
interface Target {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
}
interface Draft {
  readonly policy: VerificationPolicy;
  readonly instruction?: string;
  readonly profile?: StandardsProfile;
  readonly inherit?: boolean;
}
export function StandardsDialog({
  projectName,
  environmentId,
  projectId,
  close,
  compose,
}: Target & { projectName: string; close: () => void; compose: (text: string) => void }) {
  const gt = useGT();
  const m = useMessages();
  const read = useAtomValue(serverEnvironment.saveStandards.permissionAtom(environmentId));
  const data = useEnvironmentQuery(
    read ? serverEnvironment.standards({ environmentId, input: { projectId } }) : null,
  );
  const catalog = useEnvironmentQuery(
    read ? serverEnvironment.standards({ environmentId, input: { projectId: null } }) : null,
  );
  const save = useAtomCommand(serverEnvironment.saveStandards);
  const [busy, setBusy] = useState(false);
  const snapshot = data.data;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {gt`Project standards`}: {projectName}
          </DialogTitle>
          <DialogDescription>{gt`K2 Code sends enabled rules to agents as instructions. Models can miss them. Native commands and provider subagents may not receive updates.`}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {snapshot && catalog.data ? (
            <VerificationSettings
              key={snapshot.revision}
              environmentId={environmentId}
              projectId={projectId}
              data={{ ...snapshot, profiles: catalog.data.profiles }}
              setup
              busy={busy}
              compose={() => {
                compose(m(standardsPrompt));
                close();
              }}
              save={async (change) => {
                setBusy(true);
                const result = await save({
                  environmentId,
                  input: { projectId, revision: snapshot.revision, change },
                });
                setBusy(false);
                if (result._tag === "Success") close();
                return result._tag === "Success";
              }}
            />
          ) : (
            (data.error ?? catalog.error ?? (read ? gt`Loading…` : gt`Read only`))
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function CheckList({ checks }: { checks: readonly VerificationCheck[] }) {
  const gt = useGT();
  return (
    <div className="space-y-1">
      {checks.map((check) => (
        <div
          key={JSON.stringify([check.name, check.command, check.cwd])}
          className="rounded-md bg-muted/50 px-3 py-2 text-xs"
        >
          <p>
            {check.name}: {check.required ? gt`Required` : gt`Optional`} (
            {check.phase === "fast" ? gt`Fast` : gt`Expensive`}, {check.timeoutSeconds}s)
          </p>
          <code className="block wrap-anywhere whitespace-pre-wrap" dir="ltr">
            {check.cwd} → {check.command.trim() ? check.command : gt`Unconfigured`}
          </code>
        </div>
      ))}
    </div>
  );
}

export function VerificationSettings({
  environmentId,
  projectId,
  data,
  profile,
  save,
  busy,
  setup,
  compose,
}: Target & {
  data: StandardsSnapshot;
  profile?: StandardsProfile;
  save: (change: Change) => Promise<boolean>;
  busy: boolean;
  setup?: boolean;
  compose?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canTrust = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const detect = useAtomCommand(serverEnvironment.standardsDetect);
  const canDetect = useAtomValue(serverEnvironment.standardsDetect.permissionAtom(environmentId));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [trust, setTrust] = useState(false);
  const [loading, setLoading] = useState(false);
  const [review, setReview] = useState(false);
  const policy = (profile ?? data).verification ?? emptyPolicy;
  const [mode, setMode] = useState<"presets" | "saved" | null>(null);
  const [keys, setKeys] = useState<readonly string[]>([]);
  function begin(next: Draft) {
    setKeys(next.policy.checks.map(() => SecureRandom.uuidV4Unsafe()));
    setDraft(next);
    setReview(false);
    setTrust(!next.profile && !next.instruction && !!data.trusted);
    setMode(null);
  }
  if (!canTrust) return <CheckList checks={policy.checks} />;
  if (!draft)
    return (
      <div className="space-y-3">
        {!setup && <CheckList checks={policy.checks} />}
        <div className="flex flex-wrap gap-2">
          {projectId && canDetect && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setMode("presets")}
            >{gt`Use a preset`}</Button>
          )}
          {projectId && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setMode("saved")}
            >{gt`Use a saved profile`}</Button>
          )}
          {compose && (
            <Button
              size="sm"
              variant="outline"
              onClick={compose}
            >{gt`Set up with the agent`}</Button>
          )}
          {!setup && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => begin({ policy, inherit: !!projectId && !data.binding.verification })}
            >{gt`Verification checks`}</Button>
          )}
        </div>
        {mode === "saved" &&
          (data.profiles.length ? (
            <div className="flex flex-wrap gap-2">
              {data.profiles.map((p) => (
                <Button
                  key={p.id}
                  size="sm"
                  variant="outline"
                  disabled={!p.enabled}
                  onClick={() =>
                    begin({ profile: p, policy: p.verification ?? emptyPolicy, inherit: true })
                  }
                >
                  {p.name}
                </Button>
              ))}
            </div>
          ) : (
            <p>{gt`No saved profiles`}</p>
          ))}
        {projectId && mode === "presets" && (
          <div className="flex flex-wrap gap-2">
            {verificationPresets.map((preset) => (
              <Button
                key={preset}
                disabled={loading}
                variant="outline"
                size="sm"
                onClick={async () => {
                  setLoading(true);
                  const result = await detect({ environmentId, input: { projectId, preset } });
                  setLoading(false);
                  if (result._tag === "Success")
                    begin({
                      policy: { ...policy, checks: result.value.checks },
                      instruction: result.value.instruction,
                    });
                }}
              >
                {presetLabel(preset, m)}
              </Button>
            ))}
          </div>
        )}
      </div>
    );
  const { checks, strict, retryLimit } = draft.policy;
  const patch = (edit: Partial<VerificationPolicy>) => {
    setTrust(false);
    setDraft({ ...draft, inherit: false, policy: { ...draft.policy, ...edit } });
  };
  const update = (index: number, edit: Partial<VerificationCheck>) =>
    patch({ checks: checks.map((c, i) => (i === index ? { ...c, ...edit } : c)) });
  const invalid = checks.some(
    (c) =>
      !c.name.trim() ||
      !c.cwd.trim() ||
      !Number.isInteger(c.timeoutSeconds) ||
      c.timeoutSeconds < 1 ||
      c.timeoutSeconds > 900,
  );
  return (
    <div className="space-y-3 text-sm">
      <h3 className="font-medium">
        {draft.profile?.name ?? profile?.name ?? gt`Project standards`}
      </h3>
      {draft.profile?.rules.map((rule) => (
        <p className="whitespace-pre-wrap wrap-anywhere" key={rule.id}>
          {data.binding.rules.find((local) => local.id === rule.id)?.value ?? rule.value}
        </p>
      ))}
      {setup &&
        data.binding.rules
          .filter((rule) => !rule.override)
          .map((rule) => <p key={rule.id}>{rule.value}</p>)}
      {draft.instruction !== undefined &&
        (review ? (
          <p className="whitespace-pre-wrap">{draft.instruction}</p>
        ) : (
          <Textarea
            value={draft.instruction}
            aria-label={gt`Project standards`}
            onChange={(event) => setDraft({ ...draft, instruction: event.target.value })}
          />
        ))}
      {review ? (
        <CheckList checks={checks} />
      ) : (
        <>
          {checks.map((check, index) => (
            <div key={keys[index]} className="space-y-2 rounded-md border p-2">
              <div className="flex items-center gap-2">
                <Input
                  size="sm"
                  placeholder={gt`Name`}
                  aria-label={gt`Name`}
                  value={check.name}
                  onChange={(e) => update(index, { name: e.target.value })}
                />
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setKeys(keys.filter((_, i) => i !== index));
                    patch({ checks: checks.filter((_, i) => i !== index) });
                  }}
                >{gt`Remove`}</Button>
              </div>
              <Input
                size="sm"
                placeholder={gt`Command`}
                aria-label={gt`Command`}
                value={check.command}
                onChange={(e) => update(index, { command: e.target.value })}
              />
              {!check.command.trim() && (
                <p className="text-xs text-muted-foreground">{gt`Unconfigured`}</p>
              )}
              <div className="flex flex-wrap gap-2 text-xs">
                <label className="flex-1">
                  {gt`Working directory`}
                  <Input
                    size="sm"
                    value={check.cwd}
                    onChange={(e) => update(index, { cwd: e.target.value })}
                  />
                </label>
                <label className="w-32">
                  {gt`Timeout (seconds)`}
                  <Input
                    size="sm"
                    type="number"
                    min={1}
                    max={900}
                    value={check.timeoutSeconds}
                    onChange={(e) => update(index, { timeoutSeconds: Number(e.target.value) })}
                  />
                </label>
              </div>
              <div className="flex flex-wrap gap-4 text-xs">
                <label className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    checked={check.required}
                    onCheckedChange={(required) => update(index, { required })}
                  />
                  {gt`Required`}
                </label>
                <label className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    checked={check.phase === "expensive"}
                    onCheckedChange={(expensive) =>
                      update(index, { phase: expensive ? "expensive" : "fast" })
                    }
                  />
                  {gt`Expensive`}
                </label>
              </div>
            </div>
          ))}
          <Button
            size="xs"
            variant="outline"
            disabled={checks.length >= 24}
            onClick={() => {
              setKeys([...keys, SecureRandom.uuidV4Unsafe()]);
              patch({ checks: [...checks, blankCheck] });
            }}
          >{gt`Add check`}</Button>
        </>
      )}
      <label className="flex items-center gap-2">
        <Switch
          size="sm"
          checked={strict}
          disabled={review}
          onCheckedChange={(strict) => patch({ strict })}
        />
        {gt`Require checks before opening a PR`}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {gt`Automatic repairs`}
        {([0, 1, 2] as const).map((count) => (
          <Button
            key={count}
            size="xs"
            disabled={review}
            variant={count === retryLimit ? "default" : "outline"}
            onClick={() => patch({ retryLimit: count })}
          >
            {count || gt`Off`}
          </Button>
        ))}
      </div>
      {projectId && checks.length > 0 && review && (
        <label className="flex items-center gap-2">
          <Switch size="sm" checked={trust} onCheckedChange={setTrust} />
          {gt`Trust these commands to run automatically in this project`}
        </label>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>{gt`Cancel`}</Button>
        {review ? (
          <>
            <Button size="sm" variant="outline" onClick={() => setReview(false)}>{gt`Edit`}</Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={async () => {
                if (
                  await save({
                    type: "configure",
                    verification: draft.inherit ? null : draft.policy,
                    trust,
                    ...(profile ? { profileId: profile.id } : {}),
                    ...(draft.profile
                      ? { profile: { id: draft.profile.id, revision: draft.profile.revision } }
                      : {}),
                    ...(draft.instruction?.trim() ? { instruction: draft.instruction.trim() } : {}),
                  })
                )
                  setDraft(null);
              }}
            >{gt`Approve`}</Button>
          </>
        ) : (
          <Button size="sm" disabled={invalid} onClick={() => setReview(true)}>{gt`Review`}</Button>
        )}
      </div>
    </div>
  );
}
