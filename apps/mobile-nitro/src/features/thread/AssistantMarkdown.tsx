import {
  assistantDirectiveLabel,
  splitAssistantDirectives,
} from "@t3tools/shared/assistantDirectives";
import { Icon } from "../../ui/Icon.tsx";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useTheme } from "../../ui/theme.ts";
import { Markdown } from "../markdown/Markdown.tsx";
import { markdownWithCodexArtifactTemplateNames } from "@t3tools/shared/codexArtifactTemplatesMarkdown";
import { type ComponentProps, useMemo } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { MessageMarkdown } from "./MessageMarkdown.tsx";

export function AssistantMarkdown({
  threadRef,
  text,
  ...props
}: Omit<ComponentProps<typeof MessageMarkdown>, "threadRef"> & {
  readonly threadRef?: ComponentProps<typeof MessageMarkdown>["threadRef"];
}) {
  const theme = useTheme();
  const m = useMessages();
  const templatesAsCards = props.renderTemplate !== undefined;
  const shown = useMemo(
    () => (templatesAsCards ? text : markdownWithCodexArtifactTemplateNames(text, m)),
    [templatesAsCards, text, m],
  );
  const segments = useMemo(
    () => splitAssistantDirectives(shown, { templateCards: templatesAsCards }),
    [shown, templatesAsCards],
  );
  const markdown = (source: string, key: number) =>
    threadRef ? (
      <MessageMarkdown
        key={key}
        {...props}
        threadRef={threadRef}
        text={source}
        onCite={
          props.onCite && key !== 0
            ? (quote, start, end) => props.onCite?.(quote, key + start, key + end)
            : props.onCite
        }
      />
    ) : (
      <Markdown key={key} text={source} />
    );
  if (!segments) return markdown(shown, 0);
  return segments.map((segment) => {
    if (segment.kind === "markdown")
      return segment.markdown.trim() ? markdown(segment.markdown, segment.sourceOffset) : null;
    return (
      <View
        key={segment.sourceOffset}
        layout={{ flexDirection: "row", gap: 6, alignItems: "flex-start", paddingVertical: 6 }}
      >
        <Icon
          name={segment.name === "browser-complete" ? "checkmark" : "info.circle"}
          size={14}
          color={theme.iconSubtle}
        />
        <View layout={{ flexShrink: 1, flexDirection: "row", flexWrap: "wrap", columnGap: 8 }}>
          <Text
            fontSize={12}
            lineHeight={16}
            fontWeight="medium"
            color={theme.muted}
            numberOfLines={0}
          >
            {assistantDirectiveLabel(segment.name, m(msg("Browser task finished")))}
          </Text>
          {segment.title ? (
            <Text
              fontSize={12}
              lineHeight={16}
              color={theme.muted}
              numberOfLines={0}
              layout={{ flexShrink: 1 }}
            >
              {segment.title}
            </Text>
          ) : null}
        </View>
      </View>
    );
  });
}
