import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  recipeVariables,
  recipeModel,
  recipeSupportsPlan,
  type RecipeSummary,
  renderRecipe,
  type Recipe,
  type RecipeDraft,
  type RecipeReference,
} from "@t3tools/contracts/recipe";
import {
  recipeFormProblem,
  recipeFormState,
  type RecipeAction,
} from "@t3tools/client-runtime/recipes";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import { useEnvironmentScope } from "~/state/session";
import { useProviderWorkspaceSnapshotRefresh } from "../chat/useProviderWorkspaceSnapshotRefresh";
import { createModelSelection } from "@t3tools/shared/model";
import { useGT, useMessages } from "gt-react";
import { CopyIcon, PencilIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { RecipeChoice, RecipeInputs } from "./RecipeFields";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type Edit = { draft: RecipeDraft; editing?: Recipe; running?: Recipe };

export function RecipesSettings({
  fromThread,
  machine,
}: {
  fromThread: ThreadId | undefined;
  machine: string | undefined;
}) {
  const { environment } = useSettingsScope();
  const gt = useGT();
  return (
    <SettingsPageContainer>
      {environment?.serverConfig?.environment.capabilities.recipes ? (
        <RecipeLibrary
          key={environment.environmentId}
          environmentId={environment.environmentId}
          fromThread={environment.environmentId === machine ? fromThread : undefined}
        />
      ) : (
        <p>{gt`Recipes unavailable`}</p>
      )}
    </SettingsPageContainer>
  );
}

function RecipeLibrary({
  environmentId,
  fromThread,
}: {
  environmentId: EnvironmentId;
  fromThread: ThreadId | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const setting = useSearchableSetting();
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<RecipeAction | null>(null);
  const [error, setError] = useState("");
  const canSave = useAtomValue(serverEnvironment.saveRecipe.permissionAtom(environmentId));
  const canRun = useAtomValue(serverEnvironment.runRecipe.permissionAtom(environmentId));
  const canDelete = useAtomValue(serverEnvironment.deleteRecipe.permissionAtom(environmentId));
  const remove = useAtomCommand(serverEnvironment.deleteRecipe);
  const captured = useEnvironmentQuery(
    fromThread && canSave
      ? serverEnvironment.captureRecipe({ environmentId, input: { threadId: fromThread } })
      : null,
  );
  const library = useEnvironmentQuery(
    !fromThread ? serverEnvironment.recipesLive({ environmentId, input: {} }) : null,
  );
  const selected =
    edit?.action === "run" ? library.data?.find((r) => r.id === edit.summary.id) : edit?.summary;
  const detail = useEnvironmentQuery(
    selected && canSave
      ? serverEnvironment.getRecipe({
          environmentId,
          input: { id: selected.id, revision: selected.revision },
        })
      : null,
  );
  const close = () => {
    setEdit(null);
    if (fromThread)
      void navigate({ to: "/settings/recipes", replace: true, search: { machine: environmentId } });
  };
  const deleteRecipe = async (recipe: RecipeSummary) => {
    const message = gt`Delete recipe? Scheduled tasks that use it will stop working.`;
    if (!(
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message)
    ))
      return;
    const result = await remove({
      environmentId,
      input: { id: recipe.id, revision: recipe.revision },
    });
    setError(result._tag === "Failure" ? String(squashAtomCommandFailure(result)) : "");
  };
  if (fromThread)
    return captured.data ? (
      <RecipeForm
        key={fromThread}
        environmentId={environmentId}
        draft={captured.data}
        close={close}
      />
    ) : (
      <div className="space-y-3">
        <p>{captured.error ?? (canSave ? gt`Loading…` : gt`Recipes unavailable`)}</p>
        <Button variant="outline" onClick={close}>{gt`Cancel`}</Button>
      </div>
    );
  if (edit)
    return detail.data ? (
      <RecipeForm
        key={detail.data.revision}
        environmentId={environmentId}
        {...recipeFormState(detail.data, edit.action)}
        close={close}
      />
    ) : (
      <div className="space-y-3">
        <p>
          {detail.error ??
            library.error ??
            (!canSave
              ? gt`Recipes unavailable`
              : selected || library.isPending
                ? gt`Loading…`
                : gt`Recipe deleted. Choose another recipe.`)}
        </p>
        <Button variant="outline" onClick={close}>{gt`Cancel`}</Button>
      </div>
    );
  const matches = library.data?.filter((recipe) =>
    [recipe.name, recipe.description].some((text) =>
      text.toLowerCase().includes(search.trim().toLowerCase()),
    ),
  );
  return (
    <SettingsSection {...setting("recipes")} variant="plain">
      <Input
        type="search"
        placeholder={gt`Search recipes`}
        aria-label={gt`Search recipes`}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {error || library.error ? (
        <p role="alert" className="text-sm text-destructive">
          {error || library.error}
        </p>
      ) : null}
      {matches?.length === 0 ? (
        <p className="py-5 text-sm text-muted-foreground">
          {search ? gt`No results` : gt`Choose Save as recipe from a thread menu to get started.`}
        </p>
      ) : null}
      {matches?.map((recipe) => (
        <SettingsRow
          key={recipe.id}
          title={recipe.name}
          description={recipe.description || undefined}
          control={
            <div className="flex flex-wrap items-center gap-1">
              <Button
                size="sm"
                disabled={!canRun}
                onClick={() => setEdit({ summary: recipe, action: "run" })}
              >
                <PlayIcon />
                {gt`Run`}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={gt`Edit`}
                title={gt`Edit`}
                disabled={!canSave}
                onClick={() => setEdit({ summary: recipe, action: "edit" })}
              >
                <PencilIcon />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={gt`Duplicate`}
                title={gt`Duplicate`}
                disabled={!canSave}
                onClick={() => setEdit({ summary: recipe, action: "duplicate" })}
              >
                <CopyIcon />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={gt`Delete`}
                title={gt`Delete`}
                disabled={!canDelete}
                onClick={() => void deleteRecipe(recipe)}
              >
                <Trash2Icon />
              </Button>
            </div>
          }
        />
      ))}
    </SettingsSection>
  );
}

function RecipeForm({
  draft: initial,
  editing,
  running,
  environmentId,
  close,
}: Edit & { environmentId: EnvironmentId; close: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const openDraft = useNewThreadHandler();
  const save = useAtomCommand(serverEnvironment.saveRecipe);
  const run = useAtomCommand(serverEnvironment.runRecipe);
  const [draft, setDraft] = useState(initial);
  const [values, setValues] = useState<RecipeReference["values"]>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const projects = useProjects().filter(
    (p) => p.environmentId === environmentId && (!p.archivedAt || p.id === draft.projectId),
  );
  const project = projects.find((p) => p.id === draft.projectId);
  const settings = useEnvironmentSettings(environmentId);
  const catalog =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const providers = resolveProvidersForCwd(catalog, project?.workspaceRoot);
  const resolved = recipeModel(providers, draft.modelSelection, project?.workspaceRoot);
  const supportsPlan = recipeSupportsPlan(providers, draft.modelSelection);
  useProviderWorkspaceSnapshotRefresh({
    environmentId,
    instanceId: draft.modelSelection.instanceId,
    gitCwd: !resolved && project ? project.workspaceRoot : null,
  });
  const entries = providerInstanceEntriesFor(providers, settings, draft.projectId);
  const { instanceId, options } = draft.modelSelection;
  const model = resolved?.slug ?? draft.modelSelection.model;
  const active = entries.find((e) => e.instanceId === instanceId);
  const available = active?.enabled && active.isAvailable && !!resolved;
  const modelOptions = getCustomModelOptionsByInstance(settings, providers, instanceId, model);
  const { workspaceStrategy: workspace } = draft;
  const rendered = renderRecipe(draft, values);
  const canSubmit = useAtomValue(
    (running ? serverEnvironment.runRecipe : serverEnvironment.saveRecipe).permissionAtom(
      environmentId,
    ),
  );
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const problem = recipeFormProblem(draft, values, m, {
    prompt: rendered.prompt,
    ...(running ? { canManageProviders } : {}),
    supportsPlan,
  });
  const disabled =
    !!problem ||
    busy ||
    !canSubmit ||
    !draft.name.trim() ||
    !draft.template.trim() ||
    (workspace.type === "worktree" && !workspace.baseRef.trim()) ||
    (!!running && (!project || !available || !!rendered.error));
  const patch = (changes: Partial<RecipeDraft>) => setDraft({ ...draft, ...changes });
  const submit = async (asDraft: boolean) => {
    if (disabled) return;
    setError("");
    setBusy(true);
    if (!running) {
      const result = await save({
        environmentId,
        input: {
          draft,
          ...(editing ? { editing: { id: editing.id, revision: editing.revision } } : {}),
        },
      });
      if (result._tag === "Success") close();
      else setError(String(squashAtomCommandFailure(result)));
    } else if (project && rendered.prompt) {
      if (asDraft) {
        const opened = await openDraft(scopeProjectRef(environmentId, project.id), {
          prompt: rendered.prompt,
          launchSettings: { ...draft, modelSelection: { ...draft.modelSelection, model } },
          envMode: workspace.type === "worktree" ? "worktree" : "local",
          worktreePath: null,
          branch: workspace.type === "worktree" ? workspace.baseRef : null,
          ...(workspace.type === "worktree" ? { startFromOrigin: workspace.startFromOrigin } : {}),
        }).catch(() => null);
        if (!opened) setError(gt`K2 Code could not open a new thread.`);
      } else {
        const result = await run({
          environmentId,
          input: {
            id: running.id,
            revision: running.revision,
            values,
            projectId: project.id,
            commandId: CommandId.make(randomUUID()),
            modelSelection: draft.modelSelection,
          },
        });
        if (result._tag === "Failure") setError(String(squashAtomCommandFailure(result)));
        else
          await navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(environmentId, result.value.threadId)),
          });
      }
    }
    setBusy(false);
  };
  return (
    <SettingsSection
      title={running ? running.name : editing ? gt`Edit recipe` : gt`Save as recipe`}
      variant="plain"
    >
      <fieldset className="grid min-w-0 gap-4 text-sm" disabled={busy}>
        {running ? (
          <>
            {running.description && <p>{running.description}</p>}
            <RecipeInputs recipe={draft} values={values} onChange={setValues} />
            <div className="max-h-56 overflow-y-auto rounded-lg bg-muted/50 p-3 whitespace-pre-wrap wrap-anywhere">
              {rendered.prompt ?? draft.template}
            </div>
            {rendered.error === "length" && (
              <p role="alert">{gt`The filled-in prompt is too long.`}</p>
            )}
          </>
        ) : (
          <>
            <label className="grid gap-1.5">
              {gt`Name`}
              <Input
                maxLength={200}
                value={draft.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>
            <label className="grid gap-1.5">
              {gt`Description`}
              <Input
                value={draft.description}
                onChange={(e) => patch({ description: e.target.value })}
              />
            </label>
            <label className="grid gap-1.5">
              {gt`Prompt`}
              <Textarea
                rows={6}
                value={draft.template}
                onChange={(e) =>
                  patch({
                    template: e.target.value,
                    variables: recipeVariables(e.target.value, draft.variables),
                  })
                }
              />
            </label>
            <p className="text-xs text-muted-foreground">{gt`Use {{variable}} for inputs. Keep secrets out of recipes.`}</p>
            {draft.variables.map((v) => (
              <div key={v.name} className="grid gap-2 rounded-lg border p-3">
                <code>{v.name}</code>
                {(["label", "defaultValue", "description"] as const).map((key) => (
                  <label className="grid gap-1" key={key}>
                    {key === "label"
                      ? gt`Label`
                      : key === "description"
                        ? gt`Description`
                        : gt`Default value`}
                    <Input
                      value={v[key] ?? ""}
                      onChange={(e) =>
                        patch({
                          variables: draft.variables.map((item) =>
                            item.name === v.name ? { ...item, [key]: e.target.value } : item,
                          ),
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            ))}
          </>
        )}
        <RecipeChoice
          label={gt`Project`}
          value={draft.projectId ?? ""}
          disabled={!!running?.projectId}
          options={[
            { id: "", label: running ? gt`Select a project` : gt`Choose when running` },
            ...projects.map((p) => ({ id: p.id, label: p.title })),
          ]}
          onChange={(id) => patch({ projectId: projects.find((p) => p.id === id)?.id ?? null })}
        />
        <div className="grid gap-2">
          <Label>{gt`Model`}</Label>
          <div className="flex flex-wrap items-center gap-1">
            <ProviderModelPicker
              environmentId={environmentId}
              disabled={busy}
              activeInstanceId={instanceId}
              model={model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={modelOptions}
              isComposerOwned={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onInstanceModelChange={(id, slug) => {
                if (id !== instanceId || slug !== model)
                  patch({ modelSelection: createModelSelection(id, slug) });
              }}
            />
            {active && available && (
              <TraitsPicker
                provider={active.driverKind}
                models={active.models}
                model={model}
                modelOptions={options ?? []}
                allowPromptInjectedEffort={false}
                includePlanAgent={selectsPlanAgent(options)}
                disabled={busy}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(next) =>
                  patch({ modelSelection: createModelSelection(instanceId, model, next) })
                }
              />
            )}
          </div>
          {!available && (
            <p className="text-destructive">
              {instanceId}: {model}. {gt`Provider or model unavailable. Choose another model.`}
            </p>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <RecipeChoice
            label={gt`Permissions`}
            value={draft.runtimeMode}
            options={runtimeModeOptions.map((id) => ({
              id,
              label: m(runtimeModeConfig[id].label),
            }))}
            disabled={!!running}
            onChange={(runtimeMode) => patch({ runtimeMode })}
          />
          <RecipeChoice
            label={gt`Interaction mode`}
            value={draft.interactionMode}
            options={[
              { id: "default", label: gt`Default` },
              ...(supportsPlan ? [{ id: "plan" as const, label: gt`Plan` }] : []),
            ]}
            disabled={!!running}
            onChange={(interactionMode) => patch({ interactionMode })}
          />
          <RecipeChoice
            label={gt`Workspace`}
            value={workspace.type}
            options={[
              { id: "root", label: gt`Local` },
              { id: "worktree", label: gt`New worktree` },
            ]}
            disabled={!!running}
            onChange={(type) =>
              patch({
                workspaceStrategy:
                  type === "worktree"
                    ? { type, baseRef: "HEAD", startFromOrigin: false }
                    : { type: "root" },
              })
            }
          />
          {workspace.type === "worktree" && (
            <label className="grid gap-1.5">
              {gt`Base branch`}
              <Input
                disabled={!!running}
                value={workspace.baseRef}
                onChange={(e) =>
                  patch({ workspaceStrategy: { ...workspace, baseRef: e.target.value } })
                }
              />
            </label>
          )}
        </div>
        {workspace.type === "worktree" && (
          <label className="flex items-center gap-2">
            <Switch
              disabled={!!running}
              checked={workspace.startFromOrigin === true}
              onCheckedChange={(startFromOrigin) =>
                patch({ workspaceStrategy: { ...workspace, startFromOrigin } })
              }
            />
            {gt`Start from origin`}
          </label>
        )}
        {(problem || error) && (
          <p role="alert" className="text-destructive">
            {problem || error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={close}>{gt`Cancel`}</Button>
          {running && (
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() => void submit(true)}
            >{gt`Open as draft`}</Button>
          )}
          <Button disabled={disabled} onClick={() => void submit(false)}>
            {running ? gt`Start now` : gt`Save`}
          </Button>
        </div>
      </fieldset>
    </SettingsSection>
  );
}
