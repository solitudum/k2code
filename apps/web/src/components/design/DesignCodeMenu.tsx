import { useGT } from "gt-react";
import { ChevronDownIcon, CodeXmlIcon } from "lucide-react";

import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { DESIGN_CODE_TARGETS, type DesignCodeTarget } from "./designCode.logic";

const STACK_NAMES: Record<Exclude<DesignCodeTarget, "project">, string> = {
  "react-tailwind": "React + Tailwind",
  "react-native": "React Native",
  swiftui: "SwiftUI",
  "html-css": "HTML + CSS",
};

/** Asks the agent for code from a board or element; the request waits in the composer. */
export function DesignCodeMenu(props: {
  readonly compact: boolean;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onChoose: (target: DesignCodeTarget) => void;
}) {
  const gt = useGT();
  const label = gt`Turn into code`;
  const trigger = props.compact ? (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      onPointerDown={(event) => event.stopPropagation()}
    />
  ) : (
    <Button size="xs" variant="ghost" aria-label={label} />
  );

  return (
    <Menu onOpenChange={props.onOpenChange}>
      <SharedTooltipTrigger render={<MenuTrigger render={trigger} />} label={label}>
        <CodeXmlIcon />
        {props.compact ? null : (
          <>
            {gt({ context: "button that turns a design into code" })`Code`}
            <ChevronDownIcon />
          </>
        )}
      </SharedTooltipTrigger>
      <MenuPopup
        align={props.compact ? "end" : "start"}
        width="content"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <MenuGroup>
          <MenuGroupLabel>{label}</MenuGroupLabel>
          <MenuItem onClick={() => props.onChoose("project")}>
            <MenuItemLabel>{gt`Match this project`}</MenuItemLabel>
          </MenuItem>
        </MenuGroup>
        <MenuSeparator />
        {DESIGN_CODE_TARGETS.flatMap((target) =>
          target === "project"
            ? []
            : [
                <MenuItem key={target} onClick={() => props.onChoose(target)}>
                  <MenuItemLabel>{STACK_NAMES[target]}</MenuItemLabel>
                </MenuItem>,
              ],
        )}
      </MenuPopup>
    </Menu>
  );
}
