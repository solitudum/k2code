import { useNavigate } from "@tanstack/react-router";
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { BookOpenIcon } from "lucide-react";
import { useEnvironmentScope } from "~/state/session";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentQuery } from "~/state/query";
import type { Project } from "~/types";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function useProjectStandards(
  thread: ScopedThreadRef | null,
  project: Project | null | undefined,
  projectKey: string | undefined,
) {
  const gt = useGT();
  const navigate = useNavigate();
  const read = useEnvironmentScope(thread?.environmentId ?? null, AuthOrchestrationReadScope);
  const { data } = useEnvironmentQuery(
    thread && project && read
      ? serverEnvironment.standardsPending({
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId, projectId: project.id },
        })
      : null,
  );
  if (!project || !projectKey || !thread || !read) return { open: null, banner: null };
  const open = () =>
    void navigate({
      to: "/settings/k2",
      hash: "project-standards",
      search: {
        project: projectKey,
        machine: thread.environmentId,
        checkout: derivePhysicalProjectKey(project),
      },
      hashScrollIntoView: false,
    });
  const banner: ComposerBannerStackItem | null = !data
    ? null
    : {
        id: `standards:${thread.threadId}`,
        variant: "info",
        icon: <BookOpenIcon />,
        title: gt`Project rules awaiting review`,
        actions: <Button size="xs" variant="ghost" onClick={open}>{gt`Review`}</Button>,
      };
  return { open, banner };
}
