import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { McpServerIcon } from "../McpServerIcon";

export function McpSignInCard({
  environmentId,
  server,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly server: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const canSignIn = useAtomValue(threadEnvironment.mcpSignInStart.permissionAtom(environmentId));
  // The icon and address Settings → Tools shows; absent for a server only the agent configures.
  const gateway = useEnvironmentQuery(
    serverEnvironment.mcpGatewayServers({ environmentId, input: {} }),
    useMessages(),
  ).data;
  const listed = gateway?.servers.find((candidate) => candidate.name === server);
  return (
    <div
      data-v2-item-type="system_notice"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background">
          <McpServerIcon icon={listed?.icon} className="size-5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="truncate text-sm font-medium text-foreground">
            {gt`Sign in to ${{ server }}`}
          </p>
          {listed?.summary ? (
            <p className="truncate text-xs text-muted-foreground">{listed.summary}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">{children}</div>
      </div>
      {canSignIn ? (
        <p className="text-sm text-muted-foreground">
          <T>The agent needs this sign-in to use the server. You'll finish it in your browser.</T>
        </p>
      ) : null}
    </div>
  );
}
