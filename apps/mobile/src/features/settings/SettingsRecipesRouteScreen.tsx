import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { localizeModelOptions } from "@t3tools/client-runtime/model-traits";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import {
  recipeFormProblem,
  recipeFormState,
  type RecipeAction,
} from "@t3tools/client-runtime/recipes";
import { useEnvironmentScope } from "../../state/session";
import { providerWorkspaceSnapshotRefresh } from "../../state/provider-workspace-snapshot-refresh";
import { buildModelOptions, serverConfigForCwd } from "../../lib/modelOptions";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../lib/providerOptions";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  setComposerDraftText,
  updateComposerDraftSettings,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { RUNTIME_MODE_CHOICES } from "../threads/thread-settings-options";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { FormField, RecipeInputs, SelectRow } from "./components/SettingsFormFields";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

type Selection = RecipeAction & { environmentId: EnvironmentId };
type Session = {
  environmentId: EnvironmentId;
  draft: RecipeDraft;
  editing?: Recipe;
  running?: Recipe;
};

export function SettingsRecipesRouteScreen() {
  return <RecipesScreen />;
}
export function SettingsRecipeSaveRouteScreen({ route }: StaticScreenProps<ScopedThreadRef>) {
  return <RecipesScreen source={route.params} />;
}

function RecipesScreen({ source }: { source?: ScopedThreadRef }) {
  const gt = useGT();
  const navigation = useNavigation();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const targets = selectedTargets.filter(
    (target) => target.serverConfig.environment.capabilities.recipes,
  );
  const menu = useSettingsEnvironmentMenu();
  const insets = useSafeAreaInsets();
  const [session, setSession] = useState<Selection | null>(null);
  const [search, setSearch] = useState("");
  const config = useEnvironmentServerConfig(source?.environmentId ?? null);
  const canOperate = useEnvironmentScope(
    source?.environmentId ?? session?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const library = useEnvironmentQuery(
    session?.action === "run"
      ? serverEnvironment.recipesLive({ environmentId: session.environmentId, input: {} })
      : null,
  );
  const selected =
    session?.action === "run"
      ? library.data?.find((r) => r.id === session.summary.id)
      : session?.summary;
  const detail = useEnvironmentQuery(
    session && selected && canOperate
      ? serverEnvironment.getRecipe({
          environmentId: session.environmentId,
          input: { id: selected.id, revision: selected.revision },
        })
      : null,
  );
  const capture = useEnvironmentQuery(
    source && canOperate && config?.environment.capabilities.recipes
      ? serverEnvironment.captureRecipe({
          environmentId: source.environmentId,
          input: { threadId: source.threadId },
        })
      : null,
  );
  const editor =
    source && capture.data
      ? { environmentId: source.environmentId, draft: capture.data }
      : session && detail.data
        ? { environmentId: session.environmentId, ...recipeFormState(detail.data, session.action) }
        : null;
  return (
    <SettingsScreen
      title={source ? gt`Save as recipe` : gt`Recipes`}
      menus={source || session ? [] : [menu]}
    >
      <ScreenScrollView
        key={editor ? "editor" : "library"}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {editor ? (
          <RecipeForm
            key={session ? session.action + detail.data?.revision : "capture"}
            {...editor}
            close={() => (source ? navigation.goBack() : setSession(null))}
            edit={
              session
                ? () =>
                    setSession({ ...session, action: "edit", summary: selected ?? session.summary })
                : undefined
            }
          />
        ) : session ? (
          <>
            <Text className="text-foreground-muted">
              {detail.error ??
                library.error ??
                (!canOperate
                  ? gt`Recipes unavailable`
                  : selected || library.isPending
                    ? gt`Loading…`
                    : gt`Recipe deleted. Choose another recipe.`)}
            </Text>
            <Button fullWidth tone="text" label={gt`Cancel`} onPress={() => setSession(null)} />
          </>
        ) : source ? (
          <Text className="text-foreground-muted">
            {capture.error ?? (capture.isPending ? gt`Loading…` : gt`Recipes unavailable`)}
          </Text>
        ) : (
          <>
            <SettingsSection>
              <FormField label={gt`Search recipes`} value={search} onChange={setSearch} />
            </SettingsSection>
            {targets.length === 0 && (
              <Text className="text-foreground-muted">{gt`Recipes unavailable`}</Text>
            )}
            {targets.map((target) => (
              <Library
                key={target.environmentId}
                environmentId={target.environmentId}
                title={target.label}
                search={search}
                open={setSession}
              />
            ))}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function Library({
  environmentId,
  title,
  search,
  open,
}: {
  environmentId: EnvironmentId;
  title: string;
  search: string;
  open: (session: Selection) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(serverEnvironment.recipesLive({ environmentId, input: {} }));
  const recipes = query.data?.filter((r) =>
    [r.name, r.description].some((text) =>
      text.toLowerCase().includes(search.trim().toLowerCase()),
    ),
  );
  const canSave = useAtomValue(serverEnvironment.saveRecipe.permissionAtom(environmentId));
  const canDelete = useAtomValue(serverEnvironment.deleteRecipe.permissionAtom(environmentId));
  const canRun = useAtomValue(serverEnvironment.runRecipe.permissionAtom(environmentId));
  const remove = useAtomCommand(serverEnvironment.deleteRecipe);
  const confirm = (recipe: RecipeSummary) =>
    Dialog.alert(recipe.name, gt`Delete recipe? Scheduled tasks that use it will stop working.`, [
      { text: gt`Cancel`, style: "cancel" },
      {
        text: gt`Delete`,
        style: "destructive",
        onPress: async () => {
          const result = await remove({
            environmentId,
            input: { id: recipe.id, revision: recipe.revision },
          });
          if (result._tag === "Failure")
            Dialog.alert(gt`Recipes`, String(squashAtomCommandFailure(result)));
        },
      },
    ]);
  return (
    <SettingsSection title={title}>
      {query.error && <Text className="p-4 text-danger-foreground">{query.error}</Text>}
      {recipes?.length === 0 && (
        <Text className="p-4 text-foreground-muted">
          {search ? gt`No results` : gt`Choose Save as recipe from a thread menu to get started.`}
        </Text>
      )}
      {recipes?.map((recipe) => (
        <View key={recipe.id} className="gap-2 p-4">
          <Text textRole="body" className="font-t3-medium text-foreground">
            {recipe.name}
          </Text>
          {!!recipe.description && (
            <Text className="text-foreground-muted">{recipe.description}</Text>
          )}
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="primary"
              disabled={!canRun}
              label={gt`Run`}
              onPress={() => open({ environmentId, summary: recipe, action: "run" })}
            />
            <Button
              size="compact"
              disabled={!canSave}
              label={gt`Edit`}
              onPress={() => open({ environmentId, summary: recipe, action: "edit" })}
            />
            <Button
              size="compact"
              disabled={!canSave}
              label={gt`Duplicate`}
              onPress={() => open({ environmentId, summary: recipe, action: "duplicate" })}
            />
            <Button
              size="compact"
              tone="text"
              disabled={!canDelete}
              label={gt`Delete`}
              onPress={() => confirm(recipe)}
            />
          </View>
        </View>
      ))}
    </SettingsSection>
  );
}

function RefreshWorkspace(props: Parameters<typeof providerWorkspaceSnapshotRefresh>[0]) {
  useAtomMount(providerWorkspaceSnapshotRefresh(props));
  return null;
}

function RecipeForm({
  environmentId,
  draft: initial,
  editing,
  running,
  close,
  edit,
}: Session & { close: () => void; edit: (() => void) | undefined }) {
  const gt = useGT();
  const m = useMessages();
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [values, setValues] = useState<RecipeReference["values"]>({});
  const patch = (changes: Partial<RecipeDraft>) => setDraft({ ...draft, ...changes });
  const config = useEnvironmentServerConfig(environmentId);
  const projects = useProjects().filter(
    (p) => p.environmentId === environmentId && (!p.archivedAt || p.id === draft.projectId),
  );
  const project = projects.find((p) => p.id === draft.projectId);
  const missingProject = !!draft.projectId && !project;
  const resolved = recipeModel(
    config?.providers ?? [],
    draft.modelSelection,
    project?.workspaceRoot,
  );
  const supportsPlan = recipeSupportsPlan(config?.providers ?? [], draft.modelSelection);
  const models = buildModelOptions(
    serverConfigForCwd(config, project?.workspaceRoot ?? null),
    null,
    undefined,
    draft.projectId,
  ).filter((o) => !o.isUnavailable);
  const { modelSelection, workspaceStrategy: workspace } = draft;
  const selected = models.find(
    (o) => o.selection.instanceId === modelSelection.instanceId && o.slug === resolved?.slug,
  );
  const descriptors = localizeModelOptions(
    resolveProviderOptionDescriptors({
      capabilities: selected?.capabilities,
      selections: modelSelection.options,
    }),
    m,
  );
  const selectDetail = useSelectWorkspaceDetail();
  const save = useAtomCommand(serverEnvironment.saveRecipe);
  const run = useAtomCommand(serverEnvironment.runRecipe);
  const permitted = useAtomValue(
    (running ? serverEnvironment.runRecipe : serverEnvironment.saveRecipe).permissionAtom(
      environmentId,
    ),
  );
  const rendered = renderRecipe(draft, values);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const problem = recipeFormProblem(draft, values, m, {
    prompt: rendered.prompt,
    ...(running ? { canManageProviders } : {}),
    supportsPlan,
  });
  const disabled =
    !!problem ||
    missingProject ||
    busy ||
    !permitted ||
    !config?.environment.capabilities.recipes ||
    !draft.name.trim() ||
    !draft.template.trim() ||
    (workspace.type === "worktree" && !workspace.baseRef.trim()) ||
    (!!running && (!project || !selected || !!rendered.error));
  const submit = async (asDraft: boolean) => {
    if (disabled) return;
    setBusy(true);
    if (!running) {
      const result = await save({
        environmentId,
        input: {
          draft,
          ...(editing ? { editing: { id: editing.id, revision: editing.revision } } : {}),
        },
      });
      if (result._tag === "Failure")
        Dialog.alert(gt`Recipes`, String(squashAtomCommandFailure(result)));
      else close();
    } else if (project && rendered.prompt) {
      if (asDraft) {
        const loaded = await waitForComposerDraftsLoaded().then(
          () => true,
          () => false,
        );
        if (loaded) {
          const draftId = createNewTaskDraft({ environmentId, projectId: project.id });
          setComposerDraftText(draftId, rendered.prompt);
          updateComposerDraftSettings(draftId, {
            modelSelection: { ...modelSelection, model: resolved?.slug ?? modelSelection.model },
            runtimeMode: draft.runtimeMode,
            interactionMode: draft.interactionMode,
            workspaceSelection:
              workspace.type === "worktree"
                ? {
                    mode: "worktree",
                    branch: workspace.baseRef,
                    worktreePath: null,
                    startFromOrigin: workspace.startFromOrigin,
                  }
                : { mode: "local", branch: null, worktreePath: null },
          });
          selectDetail({ name: "Thread", params: { draft: { draftId, title: project.title } } });
        } else
          Dialog.alert(gt`Recipes`, gt`Drafts could not be loaded, so the prompt was not added.`);
      } else {
        const result = await run({
          environmentId,
          input: {
            id: running.id,
            revision: running.revision,
            values,
            projectId: project.id,
            modelSelection,
            commandId: CommandId.make(uuidv4()),
            source: "mobile",
          },
        });
        if (result._tag === "Failure")
          Dialog.alert(gt`Recipes`, String(squashAtomCommandFailure(result)));
        else
          selectDetail({
            name: "Thread",
            params: { environmentId, threadId: result.value.threadId },
          });
      }
    }
    setBusy(false);
  };
  return (
    <>
      {running ? (
        <SettingsSection title={running.name} footer={running.description}>
          <RecipeInputs recipe={draft} values={values} onChange={setValues} />
          <Text className="p-4 text-foreground-muted" numberOfLines={12}>
            {rendered.prompt ?? draft.template}
          </Text>
          {rendered.error === "length" && (
            <Text className="p-4 text-danger-foreground">{gt`The filled-in prompt is too long.`}</Text>
          )}
        </SettingsSection>
      ) : (
        <>
          <SettingsSection
            title={editing ? gt`Edit recipe` : gt`Save as recipe`}
            footer={gt`Use {{variable}} for inputs. Keep secrets out of recipes.`}
          >
            <FormField label={gt`Name`} value={draft.name} onChange={(name) => patch({ name })} />
            <FormField
              borderTop
              label={gt`Description`}
              value={draft.description}
              onChange={(description) => patch({ description })}
            />
            <FormField
              borderTop
              multiline
              label={gt`Prompt`}
              value={draft.template}
              onChange={(template) =>
                patch({ template, variables: recipeVariables(template, draft.variables) })
              }
            />
          </SettingsSection>
          {draft.variables.map((v) => (
            <SettingsSection key={v.name} title={v.name}>
              {(["label", "defaultValue", "description"] as const).map((key) => (
                <FormField
                  key={key}
                  borderTop={key !== "label"}
                  label={
                    key === "label"
                      ? gt`Label`
                      : key === "description"
                        ? gt`Description`
                        : gt`Default value`
                  }
                  value={v[key] ?? ""}
                  onChange={(value) =>
                    patch({
                      variables: draft.variables.map((item) =>
                        item.name === v.name ? { ...item, [key]: value } : item,
                      ),
                    })
                  }
                />
              ))}
            </SettingsSection>
          ))}
        </>
      )}
      {!resolved && project && (
        <RefreshWorkspace
          environmentId={environmentId}
          cwd={project.workspaceRoot}
          instanceId={modelSelection.instanceId}
        />
      )}
      {missingProject && running && edit && (
        <Button fullWidth label={gt`Edit recipe`} onPress={edit} />
      )}
      <SettingsSection>
        <SelectRow
          label={gt`Project`}
          value={
            project?.title ??
            (missingProject
              ? gt`Project unavailable`
              : running
                ? gt`Select a project`
                : gt`Choose when running`)
          }
          actions={
            running?.projectId
              ? []
              : [
                  ...(!running ? [{ id: "choose", title: gt`Choose when running` }] : []),
                  ...projects.map((p) => ({ id: p.id, title: p.title })),
                ]
          }
          onSelect={(id) => patch({ projectId: projects.find((p) => p.id === id)?.id ?? null })}
        />
        <SelectRow
          borderTop
          label={gt`Model`}
          value={
            selected
              ? selected.providerLabel + ": " + selected.label
              : modelSelection.instanceId + ": " + modelSelection.model
          }
          actions={models.map((o) => ({ id: o.key, title: o.providerLabel + ": " + o.label }))}
          onSelect={(id) => {
            const next = models.find((o) => o.key === id);
            if (next && next.key !== selected?.key) patch({ modelSelection: next.selection });
          }}
        />
        {!selected && (
          <Text className="p-4 text-danger-foreground">{gt`Provider or model unavailable. Choose another model.`}</Text>
        )}
        {descriptors.map((d) => {
          const choices =
            d.type === "select"
              ? d.options
              : [
                  { id: "on", label: gt`On` },
                  { id: "off", label: gt`Off` },
                ];
          const current = d.type === "select" ? d.currentValue : d.currentValue ? "on" : "off";
          return (
            <SelectRow
              borderTop
              key={d.id}
              label={d.label}
              value={choices.find((o) => o.id === current)?.label ?? gt`Default`}
              actions={choices.map((o) => ({ id: o.id, title: o.label }))}
              onSelect={(id) => {
                const options = applyProviderOptionSelection(descriptors, {
                  id: d.id,
                  value: d.type === "boolean" ? id === "on" : id,
                });
                if (options) patch({ modelSelection: { ...modelSelection, options } });
              }}
            />
          );
        })}
        <SelectRow
          borderTop
          label={gt`Permissions`}
          value={m(RUNTIME_MODE_CHOICES.find((c) => c.mode === draft.runtimeMode)!.label)}
          actions={
            running ? [] : RUNTIME_MODE_CHOICES.map((c) => ({ id: c.mode, title: m(c.label) }))
          }
          onSelect={(id) => {
            const choice = RUNTIME_MODE_CHOICES.find((c) => c.mode === id);
            if (choice) patch({ runtimeMode: choice.mode });
          }}
        />
        <SelectRow
          borderTop
          label={gt`Interaction mode`}
          value={draft.interactionMode === "plan" ? gt`Plan` : gt`Default`}
          actions={
            running
              ? []
              : [
                  { id: "default", title: gt`Default` },
                  ...(supportsPlan ? [{ id: "plan", title: gt`Plan` }] : []),
                ]
          }
          onSelect={(id) => patch({ interactionMode: id === "plan" ? "plan" : "default" })}
        />
        <SelectRow
          borderTop
          label={gt`Workspace`}
          value={workspace.type === "root" ? gt`Local` : gt`New worktree`}
          actions={
            running
              ? []
              : [
                  { id: "root", title: gt`Local` },
                  { id: "worktree", title: gt`New worktree` },
                ]
          }
          onSelect={(id) =>
            patch({
              workspaceStrategy:
                id === "worktree"
                  ? { type: "worktree", baseRef: "HEAD", startFromOrigin: false }
                  : { type: "root" },
            })
          }
        />
        {workspace.type === "worktree" && (
          <>
            <FormField
              borderTop
              disabled={!!running}
              label={gt`Base branch`}
              value={workspace.baseRef}
              onChange={(baseRef) => patch({ workspaceStrategy: { ...workspace, baseRef } })}
            />
            <SelectRow
              borderTop
              label={gt`Start from origin`}
              value={workspace.startFromOrigin ? gt`On` : gt`Off`}
              actions={
                running
                  ? []
                  : [
                      { id: "on", title: gt`On` },
                      { id: "off", title: gt`Off` },
                    ]
              }
              onSelect={(id) =>
                patch({ workspaceStrategy: { ...workspace, startFromOrigin: id === "on" } })
              }
            />
          </>
        )}
      </SettingsSection>
      {problem && <Text className="text-danger-foreground">{problem}</Text>}
      <Button
        fullWidth
        tone="primary"
        disabled={disabled}
        loading={busy}
        label={running ? gt`Start now` : gt`Save`}
        onPress={() => void submit(false)}
      />
      {running && (
        <Button
          fullWidth
          disabled={disabled}
          label={gt`Open as draft`}
          onPress={() => void submit(true)}
        />
      )}
      <Button fullWidth tone="text" disabled={busy} label={gt`Cancel`} onPress={close} />
    </>
  );
}
