import { environmentShell, environmentSnapshotAtom } from "../../state/shell";
import { environmentThreadDetails } from "../../state/threads";
import { createWaitingRequestAtoms } from "../../state/waiting-requests";
import { workspaceConnections } from "../../state/workspace";

export const waiting = createWaitingRequestAtoms({
  environmentsAtom: workspaceConnections.environmentsAtom,
  snapshotAtom: environmentSnapshotAtom,
  shellStatusAtom: environmentShell.statusAtom,
  statusAtom: environmentThreadDetails.statusAtom,
  errorAtom: environmentThreadDetails.errorAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
});
