import * as Schema from "effect/Schema";
import { TrimmedString } from "./baseSchemas.ts";
import {
  ThreadGroup,
  isListedThreadLineage,
  type OrchestrationV2AppThread,
} from "./orchestrationV2.ts";

export const canJoinThreadGroup = (thread: {
  readonly lineage: OrchestrationV2AppThread["lineage"];
  readonly delegatedFrom?: OrchestrationV2AppThread["delegatedFrom"] | null;
  readonly workflowRun?: OrchestrationV2AppThread["workflowRun"] | null;
}) => !thread.delegatedFrom && !thread.workflowRun && isListedThreadLineage(thread.lineage);

export const GROUP_INSTRUCTIONS_LIMIT = 8_000;
const allowedCharacters = Schema.isPattern(/^(?:[^\p{Cc}]|[\n\t])*$/u);
export const GroupInstructionsText = Schema.String.check(allowedCharacters).pipe(
  Schema.decodeTo(TrimmedString),
  Schema.check(Schema.isMaxLength(GROUP_INSTRUCTIONS_LIMIT), allowedCharacters),
);
export const SetGroupInstructions = Schema.Struct({
  groupId: ThreadGroup.fields.id,
  text: GroupInstructionsText,
});
export type SetGroupInstructions = typeof SetGroupInstructions.Type;

export class GroupInstructionsError extends Schema.TaggedError<GroupInstructionsError>()(
  "GroupInstructionsError",
  {
    reason: Schema.Literals(["invalid", "disabled", "storage"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    switch (this.reason) {
      case "disabled":
        return "Thread groups are disabled on this machine.";
      case "invalid":
        return "Invalid group instructions.";
      case "storage":
        return "Could not access group instructions.";
    }
  }
}
