import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation } from "@react-navigation/native";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type ProviderApprovalOption,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { appAtomRegistry } from "../../state/atom-registry";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { environmentShell } from "../../state/shell";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  beginWaitingApproval,
  createWaitingRequestsAtom,
  waitingResponseAtom,
  type WaitingRequest,
} from "../../state/waiting-requests";
import { workspaceConnections } from "../../state/workspace";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";
import { useAtomValueWhileVisible } from "./home-route-visibility";

const waitingRequestsAtom = createWaitingRequestsAtom({
  environmentsAtom: workspaceConnections.environmentsAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  shellStatusAtom: environmentShell.statusAtom,
  statusAtom: environmentThreadDetails.statusAtom,
  errorAtom: environmentThreadDetails.errorAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
});
const waitingCountAtom = waitingRequestsAtom.pipe(Atom.map((requests) => requests.length));

export function WaitingRequestsRow({ visible }: { readonly visible: boolean }) {
  const gt = useGT();
  const count = useAtomValueWhileVisible(waitingCountAtom, visible);
  const selectDetail = useSelectWorkspaceDetail();
  return (
    <NavigationRow
      title={gt`Waiting for you`}
      className="min-h-12 bg-transparent active:bg-row-hover"
      titleClassName="font-t3-medium"
      leading={<SymbolView name="person.badge.clock" size={20} tintColorClassName="accent-icon" />}
      accessibilityValue={count > 0 ? { text: String(count) } : undefined}
      trailing={
        <View className="flex-row items-center gap-2">
          {count > 0 ? (
            <View className="min-w-5 items-center rounded-full bg-primary px-1.5 py-0.5">
              <AppText className="font-t3-bold text-xs text-primary-foreground">{count}</AppText>
            </View>
          ) : null}
          <SymbolView name="chevron.right" size={14} tintColorClassName="accent-chevron" />
        </View>
      }
      onPress={() => selectDetail({ name: "WaitingRequests", params: undefined })}
    />
  );
}

function WaitingApproval({
  row,
  approval,
}: {
  readonly row: WaitingRequest;
  readonly approval: ThreadPendingApproval;
}) {
  const gt = useGT();
  const { environmentId } = row.thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const response = useAtomValue(waitingResponseAtom(row.key));
  const decisions: ProviderApprovalOption[] = [
    { decision: "accept", label: gt({ context: "verb, approves this request once" })`Approve` },
    { decision: "decline", label: gt({ context: "verb, rejects the approval request" })`Decline` },
  ];
  const options =
    row.status === "live" && (approval.requestKind !== "command" || approval.detail)
      ? decisions.flatMap((option) => {
          if (!approval.options) return [option];
          const offered = approval.options.find((item) => item.decision === option.decision);
          return offered ? [{ ...offered, label: option.label }] : [];
        })
      : [];
  return (
    <>
      <PendingApprovalCard
        canOperateThread={canOperate}
        approval={{ ...approval, options }}
        respondingApprovalId={response === "sending" ? approval.requestId : null}
        onRespond={async (requestId, decision) => {
          if (requestId !== approval.requestId) return;
          const command = beginWaitingApproval(
            appAtomRegistry,
            waitingRequestsAtom,
            row.key,
            decision,
            readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
          );
          if (!command) return;
          const result = await respond(command);
          if (result._tag === "Failure") {
            const failure = squashAtomCommandFailure(result);
            appAtomRegistry.set(waitingResponseAtom(row.key), {
              error:
                failure instanceof Error
                  ? failure.message
                  : gt`Failed to submit approval decision.`,
            });
          }
        }}
      />
      {response && response !== "sending" ? (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="text-sm text-danger-foreground"
        >
          {response.error}
        </AppText>
      ) : null}
    </>
  );
}

function UserOnlyPrompt({
  thread,
  id,
}: {
  readonly thread: ScopedThreadRef;
  readonly id: RuntimeRequestId;
}) {
  const gt = useGT();
  const prompt = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(thread), (items) => {
    const item = items.findLast((row) => String(row.item.id) === id)?.item;
    if (item?.type === "secret_request") return item.label;
    if (item?.type === "link_request") return item.reason;
    return null;
  });
  return prompt || gt`Input requested`;
}

function RequestRow({ row }: { readonly row: WaitingRequest }) {
  const gt = useGT();
  const navigation = useNavigation();
  const openThread = () => navigation.dispatch(StackActions.push("Thread", row.thread));
  const project = row.project ?? gt`Unavailable project`;
  return (
    <Pressable accessible={false} onPress={openThread} className="mb-4 gap-2">
      <NavigationRow
        title={row.title}
        titleClassName="font-t3-bold"
        subtitle={row.environment ? `${project} · ${row.environment}` : project}
        className="min-h-0 bg-transparent px-1 py-1 active:opacity-70"
        accessibilityHint={gt`Open thread`}
        onPress={openThread}
      />
      {row.status !== "live" ? (
        <AppText className="px-1 text-sm text-foreground-muted">
          {row.status === "loading" ? gt`Loading…` : gt`Unavailable environment`}
        </AppText>
      ) : null}
      {row.approval ? (
        <WaitingApproval row={row} approval={row.approval} />
      ) : (
        <View className="rounded-[20px] border border-border bg-card-alt p-4">
          <AppText className="text-sm leading-normal text-foreground">
            {row.kind === "approval" ? (
              <T>Approval needed</T>
            ) : row.userOnlyRequestId ? (
              <UserOnlyPrompt thread={row.thread} id={row.userOnlyRequestId} />
            ) : (
              row.question || gt`Input requested`
            )}
          </AppText>
        </View>
      )}
    </Pressable>
  );
}

export function WaitingRequestsScreen() {
  const gt = useGT();
  const goBack = useWorkspaceBackNavigation();
  const bottom = useUnadjustedBottomInset();
  const requests = useAtomValue(waitingRequestsAtom);
  return (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Waiting for you`} onBackToList={goBack} />
      <ScreenContent surface="screen">
        <LegendList
          className="flex-1"
          renderScrollComponent={NativeScrollView}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: bottom + 16,
          }}
          data={requests}
          keyExtractor={(row) => row.key}
          renderItem={({ item }) => <RequestRow row={item} />}
          estimatedItemSize={208}
          ListEmptyComponent={
            <AppText className="py-12 text-center text-base text-foreground-muted">
              <T>Nothing is waiting for you.</T>
            </AppText>
          }
        />
      </ScreenContent>
    </View>
  );
}
