import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type OrchestrationV2TurnItem,
  type ProviderMcpSignInStartInput,
} from "@t3tools/contracts";
import { mcpSignInTarget } from "@t3tools/client-runtime/work-log/presentation";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { type KeyboardEvent } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button, InlineButton } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useMcpSignInDialog } from "./McpSignInDialog";

const stopRowToggle = (event: KeyboardEvent<HTMLElement>) => event.stopPropagation();

function SignInButton({
  environmentId,
  input,
  requested,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: ProviderMcpSignInStartInput;
  readonly requested: boolean;
}) {
  const gt = useGT();
  const start = useAtomCommand(threadEnvironment.mcpSignInStart, { reportFailure: false });
  const complete = useAtomCommand(threadEnvironment.mcpSignInComplete, { reportFailure: false });
  const { server } = input;
  const { begin, dialog } = useMcpSignInDialog({
    server,
    start: async () => {
      const result = await start({ environmentId, input });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      const result = await complete({ environmentId, input: { ...input, callbackUrl } });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause) }
        : { ok: true, value: result.value };
    },
  });
  return (
    <>
      {requested ? (
        <Button size="xs" onClick={() => void begin()}>
          <T>Sign in</T>
        </Button>
      ) : (
        <InlineButton
          aria-label={gt`Sign in to ${{ server }}`}
          onClick={(event) => {
            event.stopPropagation();
            void begin();
          }}
          onKeyDown={stopRowToggle}
        >
          <T>Sign in</T>
        </InlineButton>
      )}
      {dialog}
    </>
  );
}

export function McpSignInAction({
  environmentId,
  notice,
}: {
  readonly environmentId: EnvironmentId;
  readonly notice: Extract<OrchestrationV2TurnItem, { type: "system_notice" }>;
}) {
  const gt = useGT();
  const canSignIn = useAtomValue(threadEnvironment.mcpSignInStart.permissionAtom(environmentId));
  const canDismiss = useAtomValue(threadEnvironment.mcpSignInDismiss.permissionAtom(environmentId));
  const target = mcpSignInTarget(notice, canSignIn, canDismiss);
  const canUpdateSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const dismissedServers = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
  )?.dismissedMcpSignIns;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const dismiss = useAtomCommand(threadEnvironment.mcpSignInDismiss, { reportFailure: false });
  if (!target) return null;
  const { server, signIn, dismiss: input } = target;
  const dismissNotice = async () => {
    if (!input) return;
    const result = await dismiss({ environmentId, input });
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: formatEnvironmentQueryError(result.cause) });
    }
  };
  return (
    <>
      {signIn ? (
        <SignInButton
          environmentId={environmentId}
          input={signIn}
          requested={notice.mcpSignIn?.requested === true}
        />
      ) : null}
      {input ? (
        <InlineButton
          tone="muted"
          aria-label={gt`Dismiss sign-in to ${{ server }}`}
          onClick={(event) => {
            event.stopPropagation();
            void dismissNotice();
          }}
          onKeyDown={stopRowToggle}
        >
          <T>Dismiss</T>
        </InlineButton>
      ) : null}
      {target.canMute &&
      canUpdateSettings &&
      dismissedServers &&
      !dismissedServers.includes(server) ? (
        <InlineButton
          aria-label={gt`Don't ask to sign in to ${{ server }} again`}
          onClick={async (event) => {
            event.stopPropagation();
            const result = await updateSettings({
              environmentId,
              input: { patch: { dismissedMcpSignIns: [...dismissedServers, server] } },
            });
            if (result._tag === "Success") await dismissNotice();
          }}
          onKeyDown={stopRowToggle}
        >
          <T>Don't ask again</T>
        </InlineButton>
      ) : null}
    </>
  );
}
