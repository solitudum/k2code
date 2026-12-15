export const DESIGN_CODE_TARGETS = [
  "project",
  "react-tailwind",
  "react-native",
  "swiftui",
  "html-css",
] as const;
export type DesignCodeTarget = (typeof DESIGN_CODE_TARGETS)[number];

const STACKS: Record<DesignCodeTarget, string> = {
  project: "with this project's framework, styling approach and conventions",
  "react-tailwind": "as React components styled with Tailwind CSS",
  "react-native": "as React Native components",
  swiftui: "as SwiftUI views",
  "html-css": "as semantic HTML with a separate CSS file",
};

// Read by the agent, so it stays English.
export function designCodeRequest(target: DesignCodeTarget, scope: "board" | "element"): string {
  const subject =
    scope === "board"
      ? "Turn this design board into code"
      : "Turn the selected element of this design board into a reusable component";
  return [
    `${subject} ${STACKS[target]}.`,
    "Read the board with design_read and keep its layout, spacing, colors, type and text.",
    "Make it responsive, split it into sensible components and put the files where similar code lives.",
    "If there is no project to add code to, ask me where it should go before writing files.",
  ].join(" ");
}
