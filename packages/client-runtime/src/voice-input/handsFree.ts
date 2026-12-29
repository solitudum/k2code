import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import type { HandsFreeSettings } from "@t3tools/contracts/settings";
import { getLocales, mSource, msg, type M } from "gt-i18n";
import { getMessages } from "gt-i18n/internal";
import { resolveLocale } from "../locales.ts";
import type { createReadAloudController } from "../readAloud.ts";
import {
  pendingVoiceInputRelease,
  type VoiceDraftSnapshot,
  type VoiceInputState,
} from "./controller.ts";
import { handsFreeRefusals, type HandsFreeRefusal } from "./handsFreeRefusals.ts";
import type { HandsFreeTurn, HandsFreeThread } from "./handsFreeThread.ts";

const labels = {
  preparing: msg("Preparing voice input"),
  listening: msg("Listening"),
  transcribing: msg("Transcribing"),
  thinking: msg("Thinking"),
  speaking: msg("Speaking"),
  paused: msg("Paused"),
  attention: handsFreeRefusals.request,
};

export const handsFreeCopy = {
  ...labels,
  ...handsFreeRefusals,
  name: msg("Hands-free mode"),
  start: msg("Start hands-free mode"),
  stop: msg("Stop hands-free mode"),
  stopButton: msg("Stop"),
  pause: msg("Pause"),
  resume: msg("Resume"),
  providerSignIn: msg("Sign in to the MCP server on screen, then press Resume."),
  delay: msg("Silence before sending"),
  pauseCommand: msg("Pause hands-free mode"),
  setup: msg("Choose transcription and read aloud in Settings → Voice."),
  unsupported: msg("Update the K2 Code server to use hands-free mode."),
};

export function handsFreeStartReason(supported: boolean, mcpBlocked: boolean) {
  if (!supported) return "unsupported" as const;
  if (mcpBlocked) return "mcp_sign_in" as const;
  return undefined;
}

type Phase = keyof typeof labels;
export type HandsFreeCapture = {
  ownerKey: string;
  readDraft: () => VoiceDraftSnapshot;
  commitDraft: (text: string, selection: VoiceDraftSnapshot["selection"], locale?: string) => void;
  onLevel: (level: number) => void;
  onState: (state: VoiceInputState) => void;
};

type Options = {
  ownerKey: string;
  resolve: M;
  settings: () => HandsFreeSettings;
  readAloud: ReadAloudSettings;
  player: Pick<
    ReturnType<typeof createReadAloudController>,
    "readToEnd" | "stop" | "subscribe" | "getSnapshot"
  >;
  uuid: () => string;
  foreground: () => boolean;
  capture: (target: HandsFreeCapture) => Promise<void>;
  finish: () => Promise<void>;
  cancel: () => void;
  error: (message: string) => void;
  thread: HandsFreeThread;
};

const spoken = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[-‐‑\s]+/gu, " ")
    .replace(/[.!?。！？]+$/u, "")
    .trim();

function reservedCommand(phrase: string, resolve: M) {
  if ([handsFreeCopy.stop, handsFreeCopy.stopButton].some((key) => phrase === spoken(resolve(key))))
    return "stop";
  if (
    [handsFreeCopy.pauseCommand, handsFreeCopy.pause].some((key) => phrase === spoken(resolve(key)))
  )
    return "pause";
  return null;
}

async function speechCommand(text: string, locale: string, resolve: M) {
  const phrase = spoken(text);
  if (!phrase) return "stop";
  const command = reservedCommand(phrase, resolve) ?? reservedCommand(phrase, mSource);
  if (command || locale === "auto" || locale === "en") return command;
  const output = resolveLocale("system", [locale === "pt" ? "pt-BR" : locale], getLocales(), "en");
  if (output === "en") return null;
  return reservedCommand(phrase, await getMessages({ locale: output }));
}

type Snapshot = {
  ownerKey: string;
  phase: Phase;
  reason?: HandsFreeRefusal;
  reasonLabel?: string;
} | null;

export class HandsFreeController {
  private options: Options | null = null;
  private snapshot: Snapshot = null;
  private readonly listeners = new Set<() => void>();
  private unsubscribe: (() => void) | undefined;
  private operation = new AbortController();
  private timeout: ReturnType<typeof setTimeout> | undefined;
  private lastActivity = 0;
  private target: HandsFreeTurn | null = null;
  private announced = false;
  private playbackId: string | null = null;

  readonly getSnapshot = () => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  start(options: Options) {
    this.stop();
    if (!options.foreground()) return;
    if (options.readAloud.provider === "off") {
      options.error(options.resolve(handsFreeCopy.setup));
      return;
    }
    this.options = options;
    const unwatch = options.thread.subscribe(this.refresh);
    const unlisten = options.player.subscribe(() => {
      const { id, status } = options.player.getSnapshot();
      if (status === "paused" || (id && id !== this.playbackId)) this.stop();
    });
    this.unsubscribe = () => {
      unwatch();
      unlisten();
    };
    options.player.stop();
    this.resume();
  }

  readonly stop = () => {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.interrupt();
    this.options = null;
    this.target = null;
    this.announced = false;
    this.publish(null);
  };

  readonly pause = () => {
    if (!this.options || this.snapshot?.phase === "attention") return;
    this.interrupt();
    this.publish("paused");
  };

  readonly resume = () => {
    if (!this.options || (this.snapshot && this.snapshot.phase !== "paused")) return;
    if (this.snapshot) this.interrupt();
    this.announced = false;
    this.publish("preparing");
    this.refresh();
    if (this.snapshot?.phase !== "preparing") return;
    if (!this.target) return this.listen();
    this.publish("thinking");
    if (this.target.unconfirmed) void this.reconcile(this.target);
  };

  private publish(phase: Phase | null, reason?: HandsFreeRefusal, label?: string) {
    clearTimeout(this.timeout);
    this.snapshot =
      phase && this.options
        ? {
            ownerKey: this.options.ownerKey,
            phase,
            ...(reason && { reason, reasonLabel: label ?? handsFreeCopy[reason] }),
          }
        : null;
    if (phase && phase !== "attention" && phase !== "paused") {
      const idle = phase === "thinking" || phase === "speaking" ? 15 * 60_000 : 60_000;
      this.lastActivity = performance.now();
      const expire = () => {
        const remaining = idle - (performance.now() - this.lastActivity);
        if (remaining <= 0) return this.stop();
        // oxlint-disable-next-line effecttsgo/global-timers -- The controller also runs outside an Effect runtime.
        this.timeout = setTimeout(expire, Math.ceil(remaining));
      };
      expire();
    }
    for (const listener of this.listeners) listener();
  }

  private interrupt() {
    this.operation.abort();
    this.operation = new AbortController();
    this.options?.cancel();
    if (this.playbackId) {
      const current = this.options?.player.getSnapshot().id;
      if (!current || current === this.playbackId) this.options?.player.stop();
      this.playbackId = null;
    }
  }

  private fail(message?: string) {
    const options = this.options;
    this.stop();
    if (options) options.error(message ?? options.resolve(msg("Hands-free mode stopped.")));
  }

  private attention(pending: boolean, reason?: HandsFreeRefusal) {
    const options = this.options;
    if (!options) return;
    if (this.announced) {
      if (pending && (this.snapshot?.phase !== "attention" || this.snapshot.reason !== reason))
        this.publish("attention", reason);
      return;
    }
    this.announced = true;
    this.interrupt();
    this.publish(pending ? "attention" : "paused", reason);
    void this.speak(
      options.resolve(reason ? handsFreeRefusals[reason] : labels.attention),
      "announce",
    );
  }

  private current() {
    const options = this.options;
    const turn = options?.foreground() ? options.thread.read(this.target) : null;
    if (!turn || !options) {
      this.stop();
      return null;
    }
    this.target = turn.target;
    if (turn.pending || turn.notice) {
      this.attention(!!turn.pending, turn.pending === "mcp_sign_in" ? turn.pending : undefined);
      return null;
    }
    if (this.snapshot?.phase === "attention") {
      this.publish("paused");
    }
    return turn;
  }

  private readonly refresh = () => {
    const turn = this.current();
    if (!turn || !this.target) return;
    switch (turn.status) {
      case "completed":
      case "superseded":
      case "failed":
      case "cancelled":
      case "interrupted":
      case "rolled_back":
        if (this.snapshot?.phase === "paused") {
          if (!turn.answer) this.target = null;
          return;
        }
        this.target = null;
        if (!turn.answer) return turn.mcpSignIn ? this.pauseForSignIn() : this.pause();
        this.publish("speaking");
        void this.speak(turn.answer, turn.mcpSignIn ? "mcp_sign_in" : "listen");
    }
  };

  private pauseForSignIn() {
    this.interrupt();
    this.publish("paused", "mcp_sign_in", handsFreeCopy.providerSignIn);
  }

  private async speak(text: string, after: "announce" | "listen" | "mcp_sign_in") {
    const options = this.options;
    if (!options) return;
    const { signal } = this.operation;
    const releasing = pendingVoiceInputRelease();
    if (releasing) {
      await releasing;
      if (signal.aborted) return;
      this.refresh();
      if (signal.aborted) return;
    }
    this.playbackId = `hands-free:${options.uuid()}`;
    const played = await options.player
      .readToEnd(this.playbackId, text, options.readAloud)
      .catch(() => false);
    if (signal.aborted) return;
    this.playbackId = null;
    if (!played) return this.fail(options.player.getSnapshot().error);
    if (after === "mcp_sign_in") return this.pauseForSignIn();
    if (played === "empty") return this.pause();
    if (after === "listen") this.listen();
  }

  private listen() {
    const options = this.options;
    if (!options || !this.current()) return;
    const { signal } = this.operation;
    const ownerKey = `hands-free:${options.ownerKey}`;
    let transcript = "";
    let locale = "auto";
    const { silenceMs } = options.settings();
    let floor = 0.015;
    let onset: number | undefined;
    let lastSpeech: number | undefined;
    let finishing = false;
    this.publish("preparing");
    const finish = async () => {
      finishing = true;
      this.publish("transcribing");
      await options.finish();
      if (!signal.aborted) await this.submit(transcript.trim(), locale);
    };
    void options
      .capture({
        ownerKey,
        readDraft: () => ({ ownerKey, text: "", selection: { start: 0, end: 0 } }),
        commitDraft: (text, _selection, output) => {
          transcript = text;
          locale = output ?? "auto";
        },
        onState: (state) => {
          if (signal.aborted) return;
          if (state.phase === "recording") this.publish("listening");
          else if (state.phase === "error") {
            // Let VoiceInputController enter its resource cleanup before clearing its error.
            queueMicrotask(() => {
              if (!signal.aborted) this.fail(state.error ?? undefined);
            });
          } else if (!finishing && state.phase !== "preparing") this.stop();
        },
        onLevel: (level) => {
          if (signal.aborted || finishing || this.snapshot?.phase !== "listening") return;
          const now = performance.now();
          if (level > Math.max(0.055, floor * 2.5)) {
            onset ??= now;
            if (lastSpeech !== undefined || now - onset >= 180) {
              lastSpeech = now;
              this.lastActivity = now;
            }
          } else {
            onset = undefined;
            floor += (level - floor) * 0.08;
            if (lastSpeech !== undefined && now - lastSpeech >= silenceMs) {
              void finish().catch(() => {
                if (!signal.aborted) this.fail();
              });
            }
          }
        },
      })
      .then(
        () => {
          if (!signal.aborted && this.snapshot?.phase === "preparing") this.stop();
        },
        () => {
          if (!signal.aborted) this.fail();
        },
      );
  }

  private async reconcile(target: HandsFreeTurn) {
    const result = await this.options?.thread.reconcile(target.messageId);
    if (this.target !== target) return;
    if (result === "accepted") {
      this.target = { messageId: target.messageId };
      return this.refresh();
    }
    if (result === "rejected") {
      this.target = null;
      return this.attention(false, "refused");
    }
    this.target = { ...target, unconfirmed: true };
    this.interrupt();
    this.publish("paused", "unconfirmed");
  }

  private async submit(text: string, locale: string) {
    const options = this.options;
    if (!options || !this.current()) return;
    const { signal } = this.operation;
    const command = await speechCommand(text, locale, options.resolve);
    if (signal.aborted || !this.current()) return;
    if (command === "stop") return this.stop();
    if (command === "pause") return this.pause();
    if (text.startsWith("/")) {
      this.publish("speaking");
      return this.speak(options.resolve(msg("Send commands from the screen.")), "listen");
    }
    const messageId = MessageId.make(options.uuid());
    const target = { messageId };
    this.target = target;
    this.publish("thinking");
    const result = await options.thread.send(messageId, text, signal);
    // The matching run can arrive before the RPC reply, even while paused.
    if (this.target !== target) return;
    if (result === "accepted") return this.refresh();
    if (result === "uncertain") return this.reconcile(target);
    this.target = null;
    if (result !== "cancelled") return this.attention(false, result);
    if (!this.current()) return;
    if (!signal.aborted) this.fail();
    else if (this.snapshot?.phase === "thinking") this.listen();
  }
}
