import { MessageId, type HandsFreeSettings, type ReadAloudSettings } from "@t3tools/contracts";
import { msg, type M } from "gt-i18n";
import type { createReadAloudController } from "../readAloud.ts";
import {
  pendingVoiceInputRelease,
  type VoiceDraftSnapshot,
  type VoiceInputState,
} from "./controller.ts";
import type { Decision, Request, HandsFreeThread } from "./handsFreeThread.ts";

const labels = {
  preparing: msg("Preparing voice input"),
  listening: msg("Listening"),
  transcribing: msg("Transcribing"),
  thinking: msg("Thinking"),
  speaking: msg("Speaking"),
  paused: msg("Paused"),
  decision: msg("Approve or decline"),
  confirmation: msg("Confirm your decision"),
};

export const handsFreeCopy = {
  ...labels,
  name: msg("Hands-free mode"),
  toggle: msg("Toggle hands-free mode"),
  start: msg("Start hands-free mode"),
  stop: msg("Stop hands-free mode"),
  stopButton: msg("Stop"),
  pause: msg("Pause"),
  resume: msg("Resume"),
  delay: msg("Silence before sending"),
  approval: msg("Voice approval"),
  explanation: msg("Allow simple read-only commands by voice after a second confirmation."),
  setup: msg("Choose transcription and read aloud in Settings → Voice."),
};

type Phase = keyof typeof labels;
export type HandsFreeCapture = {
  ownerKey: string;
  readDraft: () => VoiceDraftSnapshot;
  commitDraft: (text: string) => void;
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

type Snapshot = { ownerKey: string; phase: Phase } | null;

export class HandsFreeController {
  private options: Options | null = null;
  private snapshot: Snapshot = null;
  private readonly listeners = new Set<() => void>();
  private unsubscribe: (() => void) | undefined;
  private operation = new AbortController();
  private timeout: ReturnType<typeof setTimeout> | undefined;
  private lastActivity = 0;
  private messageId: MessageId | null = null;
  private request: Request | null = null;
  private decision: Decision | null = null;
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
    this.messageId = null;
    this.publish(null);
  };

  readonly pause = () => {
    if (!this.options) return;
    this.interrupt();
    this.publish("paused");
  };

  readonly resume = () => {
    if (!this.options || (this.snapshot && this.snapshot.phase !== "paused")) return;
    this.publish(this.messageId ? "thinking" : "preparing");
    this.refresh();
    if (this.snapshot?.phase === "preparing") this.listen();
  };

  private publish(phase: Phase | null) {
    clearTimeout(this.timeout);
    this.snapshot = phase && this.options ? { ownerKey: this.options.ownerKey, phase } : null;
    if (phase) {
      const idle = phase === "thinking" || phase === "speaking" ? 15 * 60_000 : 60_000;
      this.lastActivity = performance.now();
      const expire = () => {
        const remaining = idle - (performance.now() - this.lastActivity);
        if (remaining <= 0) return this.stop();
        // @effect-diagnostics-next-line globalTimers:off - The controller also runs outside an Effect runtime.
        this.timeout = setTimeout(expire, Math.ceil(remaining));
      };
      expire();
    }
    for (const listener of this.listeners) listener();
  }

  private interrupt() {
    this.operation.abort();
    this.operation = new AbortController();
    this.request = null;
    this.decision = null;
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

  private current() {
    const options = this.options;
    const turn = options?.foreground() ? options.thread.read(this.messageId) : null;
    if (!turn) this.stop();
    return turn;
  }

  private readonly refresh = () => {
    const options = this.options;
    if (!options) return;
    const turn = this.current();
    if (!turn || this.snapshot?.phase === "paused") return;
    if (this.request) {
      if (turn.request?.key === this.request.key) return;
      this.interrupt();
      if (turn.request) return this.pause();
      this.publish(this.messageId ? "thinking" : "paused");
    }
    if (turn.request) {
      this.interrupt();
      this.request = turn.request;
      const command = options.settings().voiceApproval && turn.request.command;
      const announcement = command
        ? options.resolve(msg`Run ${{ command }}? Say approve or decline.`)
        : options.resolve(msg("A request needs your attention. Review it on screen."));
      void this.speak(announcement, command ? "decision" : "paused");
      return;
    }
    if (this.snapshot?.phase !== "thinking") return;
    if (
      turn.status === "failed" ||
      turn.status === "cancelled" ||
      turn.status === "interrupted" ||
      turn.status === "rolled_back"
    ) {
      this.messageId = null;
      this.pause();
    } else if (turn.status === "completed" && turn.answer !== null) {
      this.messageId = null;
      void this.speak(turn.answer, "listening");
    }
  };

  private async speak(text: string, next: "decision" | "confirmation" | "paused" | "listening") {
    const options = this.options;
    if (!options) return;
    const { signal } = this.operation;
    this.publish("speaking");
    const releasing = pendingVoiceInputRelease();
    if (releasing) {
      await releasing;
      if (signal.aborted || !this.current()) return;
    }
    this.playbackId = `hands-free:${options.uuid()}`;
    const played = await options.player
      .readToEnd(this.playbackId, text, options.readAloud)
      .catch(() => false);
    if (signal.aborted) return;
    this.playbackId = null;
    if (!played) return this.fail(options.player.getSnapshot().error);
    if (next === "paused") this.pause();
    else this.listen(next);
  }

  private listen(phase: "listening" | "decision" | "confirmation" = "listening") {
    const options = this.options;
    if (!options || !this.current()) return;
    const { signal } = this.operation;
    const ownerKey = `hands-free:${options.ownerKey}`;
    let transcript = "";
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
      if (!signal.aborted) await this.submit(transcript.trim());
    };
    void options
      .capture({
        ownerKey,
        readDraft: () => ({ ownerKey, text: "", selection: { start: 0, end: 0 } }),
        commitDraft: (text) => {
          transcript = text;
        },
        onState: (state) => {
          if (signal.aborted) return;
          if (state.phase === "recording") this.publish(phase);
          else if (state.phase === "error") {
            // Let VoiceInputController enter its resource cleanup before clearing its error.
            queueMicrotask(() => {
              if (!signal.aborted) this.fail(state.error ?? undefined);
            });
          } else if (!finishing && state.phase !== "preparing") this.stop();
        },
        onLevel: (level) => {
          if (signal.aborted || finishing || this.snapshot?.phase !== phase) return;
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

  private async submit(text: string) {
    const options = this.options;
    if (!options) return;
    const { resolve, thread } = options;
    const { signal } = this.operation;
    const turn = this.current();
    if (!turn) return;
    const phrase = spoken(text);
    if (!phrase || phrase === spoken(resolve(handsFreeCopy.stop))) return this.stop();
    if (turn.request?.key !== this.request?.key) return this.pause();
    if (this.request) {
      if (!options.settings().voiceApproval || !this.request.command) return this.pause();
      if (!this.decision) {
        this.decision =
          phrase === spoken(resolve(msg("Approve")))
            ? "accept"
            : phrase === spoken(resolve(msg("Decline")))
              ? "decline"
              : null;
        if (!this.decision) return this.pause();
        return this.speak(
          resolve(
            this.decision === "accept" ? msg("Say confirm approval.") : msg("Say confirm decline."),
          ),
          "confirmation",
        );
      }
      const expected =
        this.decision === "accept" ? msg("Confirm approval") : msg("Confirm decline");
      if (phrase !== spoken(resolve(expected))) return this.pause();
      this.publish("thinking");
      const accepted = await thread.respond(this.request.id, this.decision, signal);
      if (!signal.aborted && !accepted) this.fail();
      return;
    }
    this.messageId = MessageId.make(options.uuid());
    this.publish("thinking");
    const accepted = await thread.send(this.messageId, text, signal);
    if (!signal.aborted && !accepted) this.fail();
  }
}
