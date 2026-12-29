import { CrossReviewReport, CrossReviewResponse } from "@t3tools/contracts/crossReview";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { MAX_RUN_OUTPUT_CHARS } from "../orchestration-v2/runOutput.ts";
import { jsonSchemaOf } from "../workflows/workflow.ts";

function output<A>(schema: Schema.Codec<A>) {
  // jsonSchemaOf describes the JSON codec, where an optional field can arrive as null.
  const codec = Schema.toCodecJson(schema);
  const decode = Schema.decodeUnknownOption(codec, { onExcessProperty: "error" });
  const decodeText = Schema.decodeUnknownOption(Schema.fromJsonString(codec), {
    onExcessProperty: "error",
  });
  return {
    schema: jsonSchemaOf(schema, true),
    decode: (value: unknown) => Option.getOrNull(decode(value)),
    fromText: (text: string) => {
      if (text.length > MAX_RUN_OUTPUT_CHARS) return null;
      const reply = text.trim();
      const json = /^```(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n```$/i.exec(reply)?.[1] ?? reply;
      return Option.getOrNull(decodeText(json));
    },
  };
}

export const reviewOutput = output(CrossReviewReport);
export const applyOutput = output(CrossReviewResponse);
export type CrossReviewOutput<A> = ReturnType<typeof output<A>>;

const submission = Schema.decodeUnknownOption(Schema.Struct({ json: Schema.String }));
const toolError = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String }));
const transportFailure =
  /\b(?:408 Request Timeout|HTTP(?: status(?: client error)?)?[: ]+\(?408|request (?:timed out|timeout)|timed out awaiting tools\/call|ETIMEDOUT|ECONNRESET)\b/i;

/** Only a transport failure leaves a submission we can recover. */
export function failedSubmission(items: ReadonlyArray<OrchestrationV2TurnItem>) {
  const last = items.findLast(
    (item) =>
      item.type === "dynamic_tool" &&
      item.parentItemId === null &&
      resolveT3McpToolId(item.toolName) === "t3_submit_output",
  );
  if (last?.type !== "dynamic_tool") return;
  const error =
    typeof last.output === "string"
      ? last.output
      : Option.getOrUndefined(toolError(last.output))?.error;
  if (
    last.status !== "failed" ||
    last.toolNonExecutionKind ||
    !error ||
    !transportFailure.test(error)
  )
    return { failure: "The result submission failed. Check the tool call in the agent's thread." };
  return {
    json: Option.getOrUndefined(submission(last.input))?.json,
    failure: "The connection timed out or closed before a complete result could be recovered.",
  };
}
