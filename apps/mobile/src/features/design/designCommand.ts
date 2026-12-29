import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import {
  formatRecreateDesignPrompt,
  parseDesignCommand,
  parseRecreateCommand,
} from "@t3tools/shared/composerTrigger";
import { imageMimeType } from "@t3tools/shared/image";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import { type DraftComposerAttachment, isComposerImageAttachment } from "../../lib/composerImages";
import {
  rememberComposerDraftSelection,
  setComposerDraftText,
} from "../../state/use-composer-drafts";

/** The message a `/design [brief]` sends, or null when `text` is not one. */
export function designCommandPrompt(
  text: string,
  resolve: MessageResolver,
): { readonly prompt: string; readonly brief: string } | null {
  const command = parseDesignCommand(text);
  if (command === null) return null;
  return {
    prompt: `${resolve(msg("Design this on the design canvas: "))}${command.brief}`,
    brief: command.brief,
  };
}

function isRecreateImageAttachment(attachment: DraftComposerAttachment | ChatAttachment): boolean {
  if (attachment.type === "image") return true;
  if ("fileUri" in attachment) return isComposerImageAttachment(attachment);
  return imageMimeType(attachment) !== null;
}

/** The message a `/recreate [note]` sends, or null when `text` is not one. */
export function recreateCommandPrompt(
  text: string,
  attachments: ReadonlyArray<DraftComposerAttachment | ChatAttachment>,
): { readonly ok: true; readonly prompt: string } | { readonly ok: false } | null {
  const command = parseRecreateCommand(text);
  if (command === null) return null;
  if (!attachments.some(isRecreateImageAttachment)) return { ok: false };
  return { ok: true, prompt: formatRecreateDesignPrompt(command.note) };
}

/** Leaves a bare `/design` in the composer as its prompt, for the user to finish the brief. */
export function fillDesignPrompt(draftKey: string, prompt: string): void {
  setComposerDraftText(draftKey, prompt);
  rememberComposerDraftSelection(draftKey, prompt, { start: prompt.length, end: prompt.length });
}
