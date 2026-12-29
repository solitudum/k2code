import { useAtomValue } from "@effect/atom-react";
import {
  checkStatus,
  verificationLabel,
  verificationReason,
} from "@t3tools/client-runtime/state/threads";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type VerificationDetails,
  type VerificationSummary,
  verificationActive,
} from "@t3tools/contracts/verification";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";

export function VerificationBadge({ thread }: { thread: ScopedThreadRef }) {
  const { environmentId, threadId } = thread;
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const { data } = useEnvironmentQuery(
    read
      ? serverEnvironment.verificationSubscribeThread({ environmentId, input: { threadId } })
      : null,
  );
  if (!data) return null;
  return <Results key={data.id} thread={thread} job={data} />;
}

function Results({ thread, job }: { thread: ScopedThreadRef; job: VerificationSummary }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = thread;
  const [details, setDetails] = useState<VerificationDetails | null>(null);
  const [log, setLog] = useState<{ index: number; text: string; next: number | null } | null>(null);
  const active = verificationActive(job.status);
  const get = useAtomCommand(serverEnvironment.verificationGet);
  const logs = useAtomCommand(serverEnvironment.verificationLogs);
  const cancel = useAtomCommand(serverEnvironment.verificationCancel);
  const run = useAtomCommand(serverEnvironment.verificationRun);
  const fix = useAtomCommand(serverEnvironment.verificationFix);
  const canRun = useAtomValue(serverEnvironment.verificationRun.permissionAtom(environmentId));
  const canCancel = useAtomValue(
    serverEnvironment.verificationCancel.permissionAtom(environmentId),
  );
  const canReadLog = useAtomValue(serverEnvironment.verificationLogs.permissionAtom(environmentId));
  const canFix = useAtomValue(serverEnvironment.verificationFix.permissionAtom(environmentId));
  const input = { threadId, id: job.id };
  const refresh = async () => {
    const result = await get({ environmentId, input });
    if (result._tag === "Success") setDetails(result.value);
  };
  const load = async (index: number, offset: number) => {
    const result = await logs({ environmentId, input: { ...input, index, offset } });
    if (result._tag === "Success")
      setLog({
        index,
        text: (offset ? (log?.text ?? "") : "") + result.value.text,
        next: result.value.next,
      });
  };
  return (
    <div className="chat-content-lane py-1 text-xs">
      <Button
        size="xs"
        variant="ghost"
        aria-expanded={!!details}
        onClick={() => (details ? setDetails(null) : void refresh())}
      >
        {verificationLabel(job, m)}
      </Button>
      {details && (
        <div className="my-1 space-y-2 rounded-lg border p-3">
          {details.reason && <p>{verificationReason(details.reason, m)}</p>}
          {details.results.map((result, index) => (
            <div
              key={JSON.stringify([result.name, result.command, result.cwd])}
              className="space-y-1"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{result.name}</span>
                <span className="text-muted-foreground">
                  {checkStatus(result.status, m)} ({result.required ? gt`Required` : gt`Optional`})
                </span>
                {canReadLog && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => (log?.index === index ? setLog(null) : void load(index, 0))}
                  >{gt`Logs`}</Button>
                )}
              </div>
              <code className="block whitespace-pre-wrap wrap-anywhere" dir="ltr">
                {result.cwd} → {result.command || gt`Unconfigured`}
              </code>
              {log?.index === index && (
                <>
                  <pre className="max-h-56 overflow-auto rounded-md bg-muted p-2 whitespace-pre-wrap wrap-anywhere">
                    {log.text || gt`No output`}
                    {result.truncated ? "…" : ""}
                  </pre>
                  {log.next !== null && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => void load(index, log.next ?? 0)}
                    >{gt`Load more`}</Button>
                  )}
                </>
              )}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {(details.status !== job.status || details.completed !== job.completed) && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void refresh()}
              >{gt`Refresh`}</Button>
            )}
            {active && canCancel && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void cancel({ environmentId, input })}
              >{gt`Cancel`}</Button>
            )}
            {!active && canRun && job.trusted && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void run({ environmentId, input: { threadId, rerunId: job.id } })}
              >{gt`Rerun`}</Button>
            )}
            {job.status === "failed" && canFix && (
              <Button
                size="xs"
                onClick={() => void fix({ environmentId, input })}
              >{gt`Fix`}</Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
