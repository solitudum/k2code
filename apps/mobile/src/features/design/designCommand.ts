import {
  formatRecreateDesignPrompt,
  parseDesignCommand,
  parseRecreateCommand,
} from "@t3tools/shared/composerTrigger";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import { type DraftComposerAttachment, isComposerImageAttachment } from "../../lib/composerImages";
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

/** The message a `/recreate [note]` sends, or null when `text` is not one. */
export function recreateCommandPrompt(
  text: string,
  attachments: ReadonlyArray<DraftComposerAttachment>,
): { readonly ok: true; readonly prompt: string } | { readonly ok: false } | null {
  const command = parseRecreateCommand(text);
  if (command === null) return null;
  if (!attachments.some(isComposerImageAttachment)) return { ok: false };
  return { ok: true, prompt: formatRecreateDesignPrompt(command.note) };
}

/** Leaves a bare `/design` in the composer as its prompt, for the user to finish the brief. */
export function fillDesignPrompt(draftKey: string, prompt: string): void {
  setComposerDraftText(draftKey, prompt);
  rememberComposerDraftSelection(draftKey, prompt, { start: prompt.length, end: prompt.length });
}
