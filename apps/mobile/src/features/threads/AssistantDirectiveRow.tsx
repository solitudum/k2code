import {
  assistantDirectiveLabel,
  type AssistantSegment,
} from "@t3tools/shared/assistantDirectives";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";

export function AssistantDirectiveRow({
  segment,
}: {
  readonly segment: Extract<AssistantSegment, { kind: "status" }>;
}) {
  const gt = useGT();
  return (
    <View className="my-1.5 flex-row items-start gap-1.5">
      <SymbolView
        name={segment.name === "browser-complete" ? "checkmark" : "info.circle"}
        size={14}
        tintColorClassName="accent-foreground-muted"
      />
      <View className="flex-1 flex-row flex-wrap gap-x-2">
        <Text className="font-t3-medium text-xs text-foreground-muted">
          {assistantDirectiveLabel(segment.name, gt`Browser task finished`)}
        </Text>
        {segment.title ? (
          <Text selectable className="text-xs text-foreground-muted">
            {segment.title}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
