import type { FileDiffMetadata } from "@pierre/diffs";
import type { ReviewDiffPreviewSource } from "@t3tools/contracts/review";

import { useDiffPanelSessionStore } from "~/diffPanelStore";
import { withNewFilesFolded } from "~/lib/diffCollapse";
import { buildFileDiffEntries, getDiffLineStat } from "~/lib/diffRendering";

const NO_FOLDED_FILES: ReadonlySet<string> = new Set();

export const isPendingFile = (fileDiff: FileDiffMetadata) =>
  fileDiff.cacheKey?.endsWith(":pending") === true;

type FileDiffEntry = ReturnType<typeof buildFileDiffEntries>[number];
interface CodeViewFile extends FileDiffEntry {
  readonly collapsed: boolean;
}

const codeViewFileCaches = {
  open: new WeakMap<FileDiffEntry, CodeViewFile>(),
  collapsed: new WeakMap<FileDiffEntry, CodeViewFile>(),
};

function codeViewFile(entry: FileDiffEntry, folds: ReadonlySet<string>) {
  const collapsed = folds.has(entry.fileKey) || isPendingFile(entry.fileDiff);
  const cache = codeViewFileCaches[collapsed ? "collapsed" : "open"];
  let file = cache.get(entry);
  if (!file) {
    file = { ...entry, collapsed };
    cache.set(entry, file);
  }
  return file;
}

function repeatedFilePaths(entries: ReadonlyArray<FileDiffEntry>): ReadonlySet<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { filePath } of entries) {
    if (seen.has(filePath)) repeated.add(filePath);
    else seen.add(filePath);
  }
  return repeated;
}

/** A source counts files whose patch has not loaded; without one, the patches are all there is. */
function diffLineStat(
  source: ReviewDiffPreviewSource | null,
  files: ReadonlyArray<FileDiffMetadata>,
) {
  if (!source?.files) return getDiffLineStat(files);
  const total = { additions: 0, deletions: 0 };
  for (const file of source.files) {
    total.additions += file.additions;
    total.deletions += file.deletions;
  }
  return total;
}

/**
 * All that the diff panel derives per file. The panel renders on every event of a running thread,
 * and there can be thousands of files: React Compiler keeps what this hook returns, but not a value
 * that the panel holds across its own hook calls.
 */
export function useDiffFileList({
  files,
  gitSource,
  lazySource,
  hideTestFiles,
  selectedPath,
  foldScopeKey,
  startsFolded,
}: {
  files: ReadonlyArray<FileDiffMetadata>;
  /** Null for a turn's or a tool call's diff. */
  gitSource: ReviewDiffPreviewSource | null;
  /** The Git source while its patches load one by one. */
  lazySource: ReviewDiffPreviewSource | null;
  hideTestFiles: boolean;
  /** A requested file stays visible. */
  selectedPath: string | null;
  foldScopeKey: string | null;
  startsFolded: boolean;
}) {
  const storedFolds = useDiffPanelSessionStore((state) =>
    foldScopeKey ? state.collapsedFileKeysByScopeKey[foldScopeKey] : undefined,
  );
  const knownFileKeys = useDiffPanelSessionStore((state) =>
    foldScopeKey ? state.knownFileKeysByScopeKey[foldScopeKey] : undefined,
  );
  // Git metadata's change type can be missing or differ from the patch's.
  const entries = buildFileDiffEntries(files, { keyByPath: gitSource !== null });
  const fileKeys = entries.map((entry) => entry.fileKey);
  // Hiding is display-only: lazy loading indexes into the full list.
  const shownEntries = hideTestFiles
    ? entries.filter((entry) => !entry.isTestFile || entry.filePath === selectedPath)
    : entries;
  const defaultFolds = startsFolded ? new Set(fileKeys) : NO_FOLDED_FILES;
  const folds = withNewFilesFolded(storedFolds, knownFileKeys, defaultFolds);
  return {
    entries,
    fileKeys,
    shownEntries,
    shownFileKeys: shownEntries.map((entry) => entry.fileKey),
    testFileCount: entries.filter((entry) => entry.isTestFile).length,
    fileStats: new Map(lazySource?.files?.map((file) => [file.path, file])),
    lineStat: diffLineStat(gitSource, files),
    repeatedPaths: repeatedFilePaths(entries),
    codeViewFiles: shownEntries.map((entry) => codeViewFile(entry, folds)),
    pendingFiles: shownEntries.flatMap(({ fileDiff }) => (isPendingFile(fileDiff) ? fileDiff : [])),
    storedFolds,
    knownFileKeys,
    folds,
    updateFolds: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => {
      if (!foldScopeKey) return;
      useDiffPanelSessionStore
        .getState()
        .updateCollapsedFileKeys(foldScopeKey, fileKeys, defaultFolds, update);
    },
  };
}
