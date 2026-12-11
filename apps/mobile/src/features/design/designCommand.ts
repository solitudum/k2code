import { parseDesignCommand } from "@t3tools/shared/composerTrigger";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import {
  rememberComposerDraftSelection,
  setComposerDraftText,
} from "../../state/use-composer-drafts";

/** The message a `/design [brief]` sends, or null when `text` is not one. */
export function designCommandPrompt(
  text: string,
): { readonly prompt: string; readonly brief: string } | null {
  const command = parseDesignCommand(text);
  if (command === null) return null;
  return {
    prompt: `${m(msg("Design this on the design canvas: "))}${command.brief}`,
    brief: command.brief,
  };
}

/** Leaves a bare `/design` in the composer as its prompt, for the user to finish the brief. */
export function fillDesignPrompt(draftKey: string, prompt: string): void {
  setComposerDraftText(draftKey, prompt);
  rememberComposerDraftSelection(draftKey, prompt, { start: prompt.length, end: prompt.length });
}
