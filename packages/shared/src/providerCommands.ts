import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";

// With attachments the same text is an ordinary prompt.
export function isProviderSignOutPrompt(message: {
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}): boolean {
  return message.attachments.length === 0 && message.text.trim().toLowerCase() === "/logout";
}
