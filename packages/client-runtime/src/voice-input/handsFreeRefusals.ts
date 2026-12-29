import type { HandsFreeAttentionRequired } from "@t3tools/contracts/orchestrationV2";
import { msg } from "gt-i18n";

export type HandsFreeRefusal = HandsFreeAttentionRequired["reason"] | "permission" | "unconfirmed";

export const handsFreeRefusals = {
  request: msg("A request needs your attention. Review it on screen."),
  mcp_sign_in: msg(
    "Hands-free mode is off because an MCP server may ask you to sign in. Turn off the server for this project or send messages on screen.",
  ),
  handoff: msg("Wait for the thread transfer to finish."),
  held_queue: msg("Resume or clear the queue on screen."),
  invalid_message: msg("Send this message on screen."),
  inactive: msg("This thread is archived or deleted."),
  busy: msg("Wait for active and queued work to finish."),
  remote_subtree: msg("K2 Code can’t check a remote child thread. Send messages on screen."),
  provider_disabled: msg("Enable the provider before resuming."),
  refused: msg("K2 Code couldn’t send your message. Check the thread."),
  permission: msg("You don’t have permission to send messages here."),
  unconfirmed: msg("K2 Code couldn’t confirm delivery. Resume to check again."),
} satisfies Record<HandsFreeRefusal, string>;
