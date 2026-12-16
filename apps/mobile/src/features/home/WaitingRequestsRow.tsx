import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useAtomValueWhileVisible } from "./home-route-visibility";
import { waiting } from "./waitingRequestAtoms";

export function WaitingRequestsRow({ visible }: { readonly visible: boolean }) {
  const gt = useGT();
  const count = useAtomValueWhileVisible(waiting.countAtom, visible);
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
