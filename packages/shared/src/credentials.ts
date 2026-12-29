import type { RecipeDraft, RecipeReference } from "@t3tools/contracts/recipe";
import { readPairingAppLink } from "./remote.ts";

export const TOKEN_PREFIX =
  /\b(?:sk-|sk_live_|pk_live_|rk_live_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|xapp-|npm_|hf_|AIza|AKIA|ASIA)[A-Za-z0-9_-]{8,}/gu;
export const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gu;
export const CREDENTIAL_URL = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/@]+@\S+/giu;

const credentialName =
  /(?:password|passphrase|api[_-]?key|access[_-]?key(?:[_-]?id)?|private[_-]?key|token|secret|authorization|webhook(?:[_-]?(?:url|path))?)$/iu;
const assignment =
  /(?:password|passphrase|api[_-]?key|access[_-]?key(?:[_-]?id)?|private[_-]?key|token|secret|authorization|webhook[_-]?url)["']?\s*[:=]\s*["']?[^\s"']/iu;
const capability =
  /\/(?:api\/hooks|v1\/hooks|api\/assets)\/\S+|https?:\/\/[^\s/]+\/(?:api\/)?(?:hooks|webhooks?)\/\S+|\/(?:guest|pair)#\S+|https?:\/\/hooks\.[^\s/]+\/\S+|[?&#](?:sig(?:nature)?|x-amz-signature|x-goog-signature|credential|ticket|key|code|auth)=\S+/iu;
const credential = /secret-ref:|-----BEGIN [\w ]*PRIVATE KEY-----|\bBearer\s+\S+/iu;

export function containsCredential(text: string) {
  return (
    credential.test(text) ||
    assignment.test(text) ||
    capability.test(text) ||
    text
      .match(/\b[a-z][a-z0-9+.-]{0,31}:\/\/pair\/?\?\S+/giu)
      ?.some((link) => readPairingAppLink(link) !== null) ||
    [CREDENTIAL_URL, TOKEN_PREFIX, JWT].some((pattern) => text.search(pattern) >= 0)
  );
}

export function isCredentialOption(id: string) {
  return /webhook/iu.test(id) || credentialName.test(id) || containsCredential(id);
}

export function recipeValuesHaveCredentials(values: RecipeReference["values"]) {
  return Object.entries(values).some(
    ([name, value]) => value && (credentialName.test(name) || containsCredential(value)),
  );
}

export function recipeHasCredentials(
  draft: RecipeDraft,
  values: RecipeReference["values"] = {},
  prompt?: string,
) {
  const { modelSelection, workspaceStrategy } = draft;
  return (
    [
      draft.name,
      draft.description,
      draft.template,
      draft.projectId,
      modelSelection.instanceId,
      modelSelection.model,
      workspaceStrategy.type === "worktree" && workspaceStrategy.baseRef,
      prompt,
    ].some((text) => text && containsCredential(text)) ||
    modelSelection.options?.some(
      ({ id, value }) => isCredentialOption(id) || containsCredential(String(value)),
    ) ||
    draft.variables.some(
      ({ name, label, description, defaultValue }) =>
        (defaultValue && credentialName.test(name)) ||
        [name, label, description, defaultValue].some((text) => text && containsCredential(text)),
    ) ||
    recipeValuesHaveCredentials(values)
  );
}
