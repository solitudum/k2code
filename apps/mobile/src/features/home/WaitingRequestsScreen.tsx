import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ProviderApprovalOption } from "@t3tools/contracts/providerPolicy";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react-native";
import { use } from "react";
import { Pressable, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { appAtomRegistry } from "../../state/atom-registry";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { waitingResponseAtom, type WaitingRequest } from "../../state/waiting-requests";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";
import { useAtomValueWhileVisible } from "./home-route-visibility";
import { waiting } from "./waitingRequestAtoms";

const hiddenApproval = Atom.make("loading" as const);

function WaitingApproval({ row }: { readonly row: WaitingRequest }) {
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const focused = useIsFocused();
  const visible = focused && tabActive;
  const approval = useAtomValueWhileVisible(
    visible ? waiting.approvalAtom(row) : hiddenApproval,
    visible,
  );
  const gt = useGT();
  const { environmentId } = row.thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const response = useAtomValue(waitingResponseAtom(row.key));
  if (typeof approval === "string") {
    return (
      <AppText className="px-1 text-sm text-foreground-muted">
        {approval === "loading" ? gt`Loading…` : gt`Thread unavailable`}
      </AppText>
    );
  }
  const decisions: ProviderApprovalOption[] = [
    { decision: "accept", label: gt({ context: "verb, approves this request once" })`Approve` },
    { decision: "decline", label: gt({ context: "verb, rejects the approval request" })`Decline` },
  ];
  const options =
    approval.requestKind !== "command" || approval.detail
      ? decisions.flatMap((option) => {
          if (!approval.options) return [option];
          const offered = approval.options.find((item) => item.decision === option.decision);
          return offered ? [{ ...offered, label: option.label }] : [];
        })
      : [];
  return (
    <>
      <PendingApprovalCard
        environmentId={environmentId}
        canOperateThread={canOperate}
        approval={{ ...approval, options }}
        respondingApprovalId={response === "sending" ? approval.requestId : null}
        onRespond={async (requestId, decision) => {
          if (requestId !== row.approvalId) return;
          const command = waiting.beginApproval(
            appAtomRegistry,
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
        subtitle={row.environment ? `${project} (${row.environment})` : project}
        className="min-h-0 bg-transparent px-1 py-1 active:opacity-70"
        accessibilityHint={gt`Open thread`}
        onPress={openThread}
      />
      {row.approvalId ? (
        <WaitingApproval row={row} />
      ) : (
        <View className="rounded-[20px] border border-border bg-card-alt p-4">
          <AppText className="text-sm leading-normal text-foreground">
            {gt`Needs your input`}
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
  const { rows, offline } = useAtomValue(waiting.inboxAtom);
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
          data={rows}
          itemsAreEqual={Equal.equals}
          keyExtractor={(row) => row.key}
          renderItem={({ item }) => <RequestRow row={item} />}
          estimatedItemSize={208}
          ListHeaderComponent={
            <View>
              {offline.map(({ environmentId, environmentLabel }) => (
                <AppText key={environmentId} className="mb-4 text-sm text-foreground-muted">
                  {gt`${{ environment: environmentLabel }} is offline. Requests there can't be shown.`}
                </AppText>
              ))}
            </View>
          }
          ListEmptyComponent={
            offline.length === 0 ? (
              <AppText className="py-12 text-center text-base text-foreground-muted">
                <T>Nothing is waiting for you.</T>
              </AppText>
            ) : null
          }
        />
      </ScreenContent>
    </View>
  );
}
