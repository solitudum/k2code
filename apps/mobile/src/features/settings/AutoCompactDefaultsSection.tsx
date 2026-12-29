import { k2AutoCompactDescription } from "@t3tools/client-runtime/k2-settings";
import {
  AUTO_COMPACT_DEFAULT_DRIVERS,
  type AutoCompactDefaultDriver,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react-native";
import { Platform } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import {
  autoCompactDriverCopy,
  autoCompactDriverLabel,
  formatAutoCompactDefaultValue,
  uniformAutoCompactDefault,
  validateAutoCompactDefaultInput,
} from "./autoCompactDefaults";
import { SettingsSection } from "./components/SettingsSection";
import { managedSettingReason, type ScopedMobileSettingsTarget } from "./settings-scoped-server";

export function AutoCompactDefaultsSection({
  targets,
  disabled,
  write,
}: {
  readonly targets: readonly ScopedMobileSettingsTarget[];
  readonly disabled: boolean;
  readonly write: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locked = managedSettingReason(targets, ["autoCompactDefaults"], m);
  const valueBelow = Platform.OS === "android";

  const editDefault = (driver: AutoCompactDefaultDriver, currentValue: string | null) => {
    const copy = autoCompactDriverCopy(driver, m);
    void Dialog.prompt({
      title: copy.promptTitle,
      message: copy.promptMessage,
      placeholder: copy.placeholder,
      initialValue: currentValue ?? "",
      confirmText: gt`Save`,
      onConfirm: (raw) => {
        const result = validateAutoCompactDefaultInput(driver, raw, currentValue, m);
        if (result.kind === "invalid") {
          Dialog.alert(result.title, result.message);
        } else if (result.kind === "save") {
          write(result.patch);
        }
      },
    });
  };

  return (
    <SettingsSection title={gt`Auto-compact after`} footer={locked ?? m(k2AutoCompactDescription)}>
      {AUTO_COMPACT_DEFAULT_DRIVERS.map((driver) => {
        const currentValue = uniformAutoCompactDefault(targets, driver);
        const valueLabel = formatAutoCompactDefaultValue(currentValue, m);
        const rowLocked = managedSettingReason(targets, [`autoCompactDefaults.${driver}`], m);
        return (
          <ListRow
            key={driver}
            leading={<ProviderIcon provider={driver} size={20} />}
            label={autoCompactDriverLabel(driver)}
            description={valueBelow ? valueLabel : undefined}
            detail={valueBelow ? undefined : valueLabel}
            disabled={disabled || rowLocked !== undefined}
            onPress={() => editDefault(driver, currentValue)}
          />
        );
      })}
    </SettingsSection>
  );
}
