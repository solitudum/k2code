import { useAtomValue } from "@effect/atom-react";
import {
  usageLimitCopy,
  usageReportAtom,
  usageReportBody,
  usageReportResource,
} from "@t3tools/client-runtime/state/usage";
import type { ChatAttachment, EnvironmentId, UsageLimitNotice } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View, type ColorValue } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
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

  return (
    <View
      className={
        stopped
          ? "mb-2 gap-2 rounded-2xl border border-danger-border bg-danger p-3"
          : "mb-2 gap-2 rounded-2xl border border-warning-border bg-warning p-3"
      }
    >
      <View className="flex-row items-start gap-2">
        <SymbolView
          name={stopped ? "exclamationmark.circle" : "exclamationmark.triangle"}
          size={18}
          tintColorClassName={stopped ? "accent-danger-foreground" : "accent-warning-foreground"}
        />
        <View className="min-w-0 flex-1 gap-1" accessibilityLiveRegion="polite">
          <Text className="font-t3-medium text-sm text-foreground">{copy.title}</Text>
          <Text className="text-sm text-foreground-secondary">
            {notice.model}: {notice.task}
          </Text>
          <Text className="text-sm text-foreground-secondary">
            {copy.status} {copy.reset}
          </Text>
        </View>
      </View>
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        {resource ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            className="min-h-10 flex-row items-center gap-1.5"
            onPress={() => setExpanded(!expanded)}
          >
            <SymbolView
              name={expanded ? "chevron.up" : "chevron.down"}
              size={12}
              tintColor={props.iconColor}
            />
            <Text className="font-t3-medium text-sm text-foreground">{copy.report}</Text>
          </Pressable>
        ) : null}
        {expanded && AsyncResult.isSuccess(report) ? (
          <CopyTextButton
            accessibilityLabel={copy.copy}
            text={report.value}
            tintColor={props.iconColor}
          />
        ) : null}
        <Button
          size="compact"
          label={copy.open}
          icon="arrow.up.right"
          onPress={() => openThread({ environmentId, threadId: notice.childThreadId })}
        />
      </View>
      {expanded && resource ? (
        <View className="border-t border-border-subtle pt-2">
          {AsyncResult.isSuccess(report) ? (
            props.renderMarkdown(usageReportBody(report.value))
          ) : (
            <Text className="text-sm text-foreground-muted">
              {failed ? copy.error : copy.loading}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
