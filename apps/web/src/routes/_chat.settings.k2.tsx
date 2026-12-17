import { createFileRoute } from "@tanstack/react-router";
import { K2SettingsPanel } from "../components/settings/K2SettingsPanel";

export const Route = createFileRoute("/_chat/settings/k2")({ component: K2SettingsPanel });
