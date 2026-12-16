import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { T3UIKit } from "app-t3uikit";
import {
  mcpSignInTarget,
  type McpSignInTarget,
} from "@t3tools/client-runtime/work-log/presentation";
import { msg } from "gt-i18n";
import { Atom } from "effect/reactivity";
import { useRef, useState } from "react";
import { renderRoot, Text, ViewController } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import { RequestError, RequestField } from "./RequestCards.tsx";

export function useMcpSignIn(environmentId: EnvironmentId, item: OrchestrationV2TurnItem) {
  const canSignIn = useAtomValue(threadEnvironment.mcpSignInStart.permissionAtom(environmentId));
  const canDismiss = useAtomValue(threadEnvironment.mcpSignInDismiss.permissionAtom(environmentId));
  const target = mcpSignInTarget(item, canSignIn, canDismiss);
  if (!target) return null;
  return {
    canSignIn: target.signIn !== null,
    open: () => openMcpSignInSheet({ environmentId, target }),
  };
}

type SheetTarget = { readonly environmentId: EnvironmentId; readonly target: McpSignInTarget };

// One native sheet, reused; `session` keeps a result that lands after a close from acting.
const sheetTargetAtom = Atom.make<(SheetTarget & { readonly session: number }) | null>(null).pipe(
  Atom.keepAlive,
);
let sheet: ViewController | undefined;
let native: T3UIKit | undefined;
let sessions = 0;
const uikit = () => (native ??= new T3UIKit());

function openMcpSignInSheet(target: SheetTarget) {
  const session = ++sessions;
  appAtomRegistry.set(sheetTargetAtom, { ...target, session });
  if (sheet === undefined) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SheetContent />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  uikit().presentSheet(
    sheet,
    target.target.signIn
      ? mNow(msg`Sign in to ${{ server: target.target.server }}`)
      : mNow(msg`Dismiss sign-in to ${{ server: target.target.server }}`),
    "",
    () => {},
    () => {
      if (isOpen(session)) appAtomRegistry.set(sheetTargetAtom, null);
    },
  );
}

const isOpen = (session: number) => appAtomRegistry.get(sheetTargetAtom)?.session === session;

function SheetContent() {
  const target = useAtomValue(sheetTargetAtom);
  return target === null ? null : (
    <McpSignIn
      key={target.session}
      environmentId={target.environmentId}
      target={target.target}
      session={target.session}
    />
  );
}

const quiet = { reportFailure: false, reportDefect: false } as const;

/**
 * apps/mobile's McpSignInSheet: the agent keeps the credential; the user approves in a browser,
 * then pastes back the address it lands on, which is often a localhost page on another machine.
 */
function McpSignIn(props: {
  readonly environmentId: EnvironmentId;
  readonly target: McpSignInTarget;
  readonly session: number;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { signIn, dismiss } = props.target;
  const canMute = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const dismissedServers = useAtomValue(
    serverEnvironment.settingsValueAtom(props.environmentId),
  )?.dismissedMcpSignIns;
  const [url, setUrl] = useState<string | null>(null);
  const callbackUrl = useRef("");
  const [hasCallback, setHasCallback] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closed = () => !isOpen(props.session);
  const close = () => {
    if (closed()) return;
    appAtomRegistry.set(sheetTargetAtom, null);
    uikit().dismissSheet();
  };

  const failed = (result: AtomCommandResult<unknown, unknown> & { readonly _tag: "Failure" }) => {
    if (isAtomCommandInterrupted(result)) return;
    setError(
      errorDisplayMessage(squashAtomCommandFailure(result), mNow) ??
        mNow(msg("The sign-in couldn't continue. Try again.")),
    );
  };
  const signedIn = () => {
    impactHaptic();
    close();
  };
  const openSignInPage = async () => {
    if (!signIn) return;
    setBusy(true);
    setError(null);
    let page = url;
    if (page === null) {
      const result = await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.mcpSignInStart,
        { environmentId: props.environmentId, input: signIn },
        quiet,
      );
      if (closed()) return;
      if (result._tag === "Failure") {
        setBusy(false);
        failed(result);
        return;
      }
      if (result.value.authorizationUrl === null) {
        setBusy(false);
        signedIn();
        return;
      }
      page = result.value.authorizationUrl;
      setUrl(page);
    }
    setBusy(false);
    if (!(await t3Platform().openURL(page)))
      setError(mNow(msg("Could not open the sign-in page.")));
  };
  const finish = async () => {
    const pasted = callbackUrl.current.trim();
    if (!signIn || pasted.length === 0) return;
    setBusy(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.mcpSignInComplete,
      { environmentId: props.environmentId, input: { ...signIn, callbackUrl: pasted } },
      quiet,
    );
    if (closed()) return;
    setBusy(false);
    if (result._tag === "Success") signedIn();
    else failed(result);
  };

  const dismissNotice = async () => {
    if (!dismiss) return close();
    setBusy(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.mcpSignInDismiss,
      {
        environmentId: props.environmentId,
        input: dismiss,
      },
      quiet,
    );
    if (closed()) return;
    setBusy(false);
    if (result._tag === "Success") close();
    else failed(result);
  };

  return (
    <ScrollPage
      gap={20}
      paddingTop={20}
      paddingBottom={20}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      {signIn ? (
        <>
          <Text fontSize={14} lineHeight={20} color={theme.muted}>
            {m(
              msg(
                "Approve access in your browser. It then opens a page that may not load: copy that page's address and paste it here.",
              ),
            )}
          </Text>
          <Button
            label={m(msg("Open sign-in page"))}
            icon="globe"
            tone="secondary"
            fullWidth
            disabled={busy}
            onPress={() => void openSignInPage()}
          />
        </>
      ) : null}
      {url !== null ? (
        <RequestField
          placeholder="http://127.0.0.1:…/callback?code=…"
          editable={!busy}
          onChange={(text) => {
            callbackUrl.current = text;
            setHasCallback(text.trim().length > 0);
          }}
        />
      ) : null}
      <RequestError message={error} />
      {url !== null ? (
        <Button
          label={m(msg("Finish sign-in"))}
          tone="primary"
          fullWidth
          disabled={busy || !hasCallback}
          onPress={() => void finish()}
        />
      ) : null}
      {dismiss ? (
        <Button
          label={m(msg("Dismiss"))}
          tone="secondary"
          fullWidth
          disabled={busy}
          onPress={() => void dismissNotice()}
        />
      ) : null}
      {props.target.canMute &&
      canMute &&
      dismissedServers !== undefined &&
      !dismissedServers.includes(props.target.server) ? (
        <Button
          label={m(msg("Don't ask again"))}
          tone="secondary"
          fullWidth
          disabled={busy}
          onPress={async () => {
            setBusy(true);
            setError(null);
            const result = await runAtomCommand(
              appAtomRegistry,
              serverEnvironment.updateSettings,
              {
                environmentId: props.environmentId,
                input: {
                  patch: { dismissedMcpSignIns: [...dismissedServers, props.target.server] },
                },
              },
              quiet,
            );
            if (closed()) return;
            setBusy(false);
            if (result._tag === "Success") await dismissNotice();
            else failed(result);
          }}
        />
      ) : null}
      <Button label={m(msg("Cancel"))} tone="secondary" fullWidth onPress={close} />
    </ScrollPage>
  );
}
