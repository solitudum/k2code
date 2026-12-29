import { createFileRoute } from "@tanstack/react-router";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { RecipesSettings } from "../components/settings/RecipesSettings";

export const Route = createFileRoute("/_chat/settings/recipes")({
  validateSearch: (raw): { fromThread?: ThreadId } =>
    typeof raw.fromThread === "string" && raw.fromThread.trim()
      ? { fromThread: ThreadId.make(raw.fromThread.trim()) }
      : {},
  component: RecipesRoute,
});

function RecipesRoute() {
  const { fromThread, machine } = Route.useSearch();
  return <RecipesSettings fromThread={fromThread} machine={machine} />;
}
