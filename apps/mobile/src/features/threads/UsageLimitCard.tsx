import { useAtomValue } from "@effect/atom-react";
import {
  usageLimitCopy,
  usageReportAtom,
  usageReportBody,
  usageReportResource,
} from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { UsageLimitNotice } from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View, type ColorValue } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAssetUrlState } from "../../state/assets";
import { CopyTextButton } from "./CopyTextButton";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

export function UsageLimitCard(props: {
  notice: UsageLimitNotice;
  environmentId: EnvironmentId;
  file: ChatAttachment | undefined;
  iconColor: ColorValue;
  renderMarkdown: (text: string) => ReactNode;
}) {
  const { notice, environmentId } = props;
  const openThread = useOpenLinkedThread();
  const [expanded, setExpanded] = useState(false);
  const time = notice.resetAt
    ? new Date(notice.resetAt).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : undefined;
  const copy = usageLimitCopy(notice, useMessages(), time);
  const resource = usageReportResource(props.file);
  const asset = useAssetUrlState(environmentId, expanded ? resource : null);
  const report = useAtomValue(usageReportAtom(asset));
  const failed = asset._tag === "Failure" || AsyncResult.isFailure(report);
  const stopped = notice.kind === "limit";

  const details = `${copy.reset ? `${copy.reset} ` : ""}${notice.model}: ${notice.task}`;
  const clamped = Boolean(resource) && !expanded;
  const summary = (
    <>
      <SymbolView
        name={stopped ? "exclamationmark.circle" : "exclamationmark.triangle"}
        size={14}
        tintColorClassName={stopped ? "accent-danger-foreground" : "accent-warning-foreground"}
      />
      <View className="min-w-0 flex-1">
        <Text
          className="font-t3-medium text-xs text-foreground"
          numberOfLines={clamped ? 1 : undefined}
        >
          {copy.title}
        </Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={clamped ? 1 : undefined}>
          {details}
        </Text>
      </View>
    </>
  );

  return (
    <View className="my-1.5 gap-1.5">
      <View className="flex-row items-center gap-3" accessibilityLiveRegion="polite">
        {resource ? (
          <Pressable
            accessibilityRole="button"
            accessibilityHint={copy.report}
            accessibilityState={{ expanded }}
            className="min-w-0 flex-1 flex-row items-center gap-2"
            onPress={() => setExpanded(!expanded)}
          >
            {summary}
            <SymbolView
              name={expanded ? "chevron.up" : "chevron.down"}
              size={11}
              tintColor={props.iconColor}
            />
          </Pressable>
        ) : (
          <View className="min-w-0 flex-1 flex-row items-center gap-2">{summary}</View>
        )}
        {expanded && AsyncResult.isSuccess(report) ? (
          <CopyTextButton
            accessibilityLabel={copy.copy}
            text={report.value}
            tintColor={props.iconColor}
            iconSize={14}
            buttonSize={28}
          />
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy.open}
          hitSlop={8}
          className="size-7 items-center justify-center"
          onPress={() => openThread({ environmentId, threadId: notice.childThreadId })}
        >
          <SymbolView name="arrow.up.right" size={14} tintColor={props.iconColor} />
        </Pressable>
      </View>
      {expanded && resource ? (
        <View className="ms-5.5 rounded-xl border border-border-subtle px-3 py-2">
          {AsyncResult.isSuccess(report) ? (
            props.renderMarkdown(usageReportBody(report.value))
          ) : (
            <Text className="text-xs text-foreground-muted">
              {failed ? copy.error : copy.loading}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
