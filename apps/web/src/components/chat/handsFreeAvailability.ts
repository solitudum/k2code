import { useAtomValue } from "@effect/atom-react";
import {
  createHandsFreeMcpAtom,
  handsFreeStartReason,
  handsFreeSupportedAtom,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";

const mcpSignIn = createHandsFreeMcpAtom(serverEnvironment, environmentThreadShells);
const support = Atom.family((environmentId: EnvironmentId) =>
  handsFreeSupportedAtom(environmentSession.initialConfigValueAtom(environmentId)),
);
const unavailable = Atom.make(false);

export function useHandsFreeAvailability(ref: ScopedThreadRef | null) {
  const supportedAtom = ref ? support(ref.environmentId) : unavailable;
  const mcpSignInAtom = ref ? mcpSignIn(ref) : unavailable;
  const supported = useAtomValue(supportedAtom);
  const disabledReason = handsFreeStartReason(supported, useAtomValue(mcpSignInAtom));
  return { supportedAtom, mcpSignInAtom, supported, disabledReason };
}
