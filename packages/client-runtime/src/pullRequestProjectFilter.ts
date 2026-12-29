import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

interface FilterProject {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly repositoryIdentity?: { readonly canonicalKey?: string | undefined } | null | undefined;
  readonly title: string;
  readonly workspaceRoot: string;
}

function formatDistinguishedTitle(title: string, suffixes: ReadonlyArray<string>): string {
  return suffixes.length === 0 ? title : `${title} (${suffixes.join(", ")})`;
}

function distinguishTitles<Project extends FilterProject>(
  entries: ReadonlyArray<{ readonly project: Project; readonly suffixes: ReadonlyArray<string> }>,
  suffix: (project: Project) => string,
) {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const title = formatDistinguishedTitle(entry.project.title, entry.suffixes);
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  return entries.map((entry) =>
    (counts.get(formatDistinguishedTitle(entry.project.title, entry.suffixes)) ?? 0) > 1
      ? { ...entry, suffixes: [...entry.suffixes, suffix(entry.project)] }
      : entry,
  );
}

export function pullRequestFilterProjects<Project extends FilterProject>(
  projects: ReadonlyArray<Project>,
  environmentLabels: ReadonlyMap<EnvironmentId, string>,
  selectedProject?: Pick<FilterProject, "id" | "environmentId">,
) {
  const byRepository = new Map<string, Project>();
  for (const project of projects) {
    const repository = project.repositoryIdentity?.canonicalKey?.toLowerCase();
    const key = JSON.stringify([
      project.environmentId,
      repository ? ["repository", repository] : ["project", project.id],
    ]);
    const selected =
      project.id === selectedProject?.id && project.environmentId === selectedProject.environmentId;
    if (!byRepository.has(key) || selected) byRepository.set(key, project);
  }

  const initial = [...byRepository.values()].map((project) => ({
    project,
    suffixes: [] as ReadonlyArray<string>,
  }));
  const byServer = distinguishTitles(
    initial,
    (project) => environmentLabels.get(project.environmentId) ?? project.environmentId,
  );
  const byPath = distinguishTitles(byServer, (project) => project.workspaceRoot);
  const byEnvironment = distinguishTitles(byPath, (project) => project.environmentId);
  return distinguishTitles(byEnvironment, (project) => project.id)
    .map(({ project, suffixes }) =>
      suffixes.length === 0
        ? project
        : { ...project, title: formatDistinguishedTitle(project.title, suffixes) },
    )
    .sort((left, right) => left.title.localeCompare(right.title));
}
