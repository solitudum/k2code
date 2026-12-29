# Voice input

Dictate into the composer, citation comments, diff/file annotations, PR comments, and desktop browser annotations. Ordinary dictation adds text to your draft for review. Only hands-free mode sends spoken messages automatically.

## Send a recording

Turn on **Settings → Voice → Raw audio** on this device to record a message for a model that accepts audio. Press **Send** while recording to stop and send in one step. To review the recording first, press **Stop**. You can remove it or keep typing. When you send, your text and recording go together in one message. The recording skips transcription and transcript cleanup. Once sent, it stays in the thread for playback.

Dictation is the default. It still applies to other editors and models that don’t advertise audio support. You can also attach an existing `.wav` or `.m4a` file.

- With a ChatGPT sharing connection, Codex uses dictation even when **Raw audio** is on. With a Codex CLI connection, you can send recordings to models that support audio.
- [Antigravity](./providers-antigravity.md#skills-and-attachments) supports WAV and other audio formats up to 20 MiB per file.
- [ACP Registry and local ACP agents](./providers-acp.md) that advertise audio prompts receive up to 10 MiB of WAV audio per message. If FFmpeg is available on the host, K2 Code can convert AAC recordings in M4A files to WAV within that limit. Other files remain available by path.

## Choose where audio goes

These destinations apply to dictation. With **Raw audio**, the recording can upload to the thread’s environment as soon as it’s attached. The agent receives it when you send the message.

- **Web and desktop**: When K2 Code runs on the computer you are using (the desktop app, or a browser on `localhost`), the first microphone press picks that computer, downloads its speech model once, and keeps your audio there. Anywhere else, dictation waits until you choose a destination in **Settings → Voice → Transcribe with**, which is also where you change it:
  - **On this Mac (Apple Speech)** (macOS 26+ desktop): Transcribes locally on your Mac (silence filtering and filler removal unavailable; dictionary applies only with cleanup enabled).
  - **A connected environment**: Sends audio over your authenticated connection to transcribe locally on that host and discards the audio. Never silently fails over to another host.
  - **Cloud providers (OpenAI, Grok Voice Transcribe, OpenRouter, ElevenLabs)**: Configure an API key (or [secret reference](./secrets.md)) on an environment to forward recordings to that provider. For OpenRouter you can choose **Sign in with OpenRouter** instead of pasting a key. Dictation starts on a default OpenRouter model; each user can pick another from its live STT catalog in **Settings → Voice**, and K2 Code requests zero data retention.
- **Mobile (iOS and Android)**: Transcribes on-device by default (iOS 26+ or Android 12+ with compatible Google speech services; first use may download a speech model, then works offline). To transcribe on a paired environment or cloud provider instead, configure **Settings → Voice → Transcribe on**. Keep K2 Code open while dictating on Android.

When a client sends an M4A recording for local transcription, the host needs FFmpeg on its PATH to decode it. Cloud dictation can forward M4A without FFmpeg.

## Where settings live

To hide the microphone and disable the shortcut, open **Settings → Voice**. On web and desktop, set **Transcribe with** to **Off** and turn off **Raw audio**. If you leave **Raw audio** on, you can still record for supported models. On mobile, turning off **Enable dictation** disables both modes. Read aloud stays available.

**Settings → Voice** shows what most people change: **Transcribe with**, the model in use (with a **Download** button if it isn't on disk yet), **Language**, **Your dictionary**, **Clean up transcripts**, and **Raw audio** (off by default). Everything else is under **Advanced**: Microphone, Recognition, Models, the project dictionary, and cleanup options. Settings search opens **Advanced** for you.

## Set up a local transcription model

The **Model** line downloads the selected model. To pick another, open **Advanced → Models**, filter by language, download a model, and select **Use model** (reuses matching files from Handy or the Hugging Face cache, or link an existing file via **Use existing**—Core ML/ONNX/MLX builds aren't supported).

- **Advanced → Recognition**: Configure GPU/CPU (**Auto** falls back to CPU once on GPU error), idle unload timeout, and **Streaming transcription** (transcribes while you record so the text is ready sooner; turn it off if your machine falls behind).
- **Unload now** in **Advanced → Recognition** (on mobile, **Settings → Voice → Advanced → Model memory**) frees the loaded model from memory while the engine is idle. The model stays downloaded and selected. Hovering over or focusing the microphone, or returning to a mobile composer, can load it again before you record. Choose **Immediately** to skip automatic preloading.

## Dictate and shortcuts

- You can keep typing, paste text, or mention files in the chat composer while you dictate. Cancelling dictation keeps your edits.
- Press the microphone button or `mod+shift+d` to start (`Esc` discards; max recording length: **5 minutes**). While you record, the microphone becomes **Stop**: press it or the shortcut again to put the transcript in your draft without sending.
- Configure tap vs. hold behavior in **Settings → Voice → Advanced → Dictation shortcut** (**Auto**, **Hold**, or **Toggle**), or remap the chord in [Keybindings](./keybindings.md).
- Pressing **Send** (or Save/Comment/Submit) while recording finishes transcription and submits automatically.

## Work hands-free

Choose transcription and **Read aloud** in **Settings → Voice**. In an existing thread, select the headphones beside the microphone. On web and desktop, focus the composer you want to use, then press `mod+alt+v` or choose **Start hands-free mode** in the command palette.

If the headphones ask you to update K2 Code, update the server for this thread. Each environment needs its own update.

Hands-free mode is unavailable if an [HTTP MCP server](./tools.md) is enabled in K2 Code for this thread or any of its child threads, even if you’re signed in. Turn off the server for the affected threads or the project, or send messages on screen.

Wait for **Listening**, then speak. After 1.2 seconds of silence, K2 Code sends the message without touching your draft. Change **Settings → K2 Code → Silence before sending** if you need longer pauses. K2 Code reads the final reply, skips code, then listens again.

If your provider asks you to sign in to an MCP server during a hands-free turn, K2 Code reads the reply and pauses. Sign in on screen, then select **Resume**. You can resume even if the notice stays in the thread.

Select **Pause** to discard a recording or cut playback short. While listening, you can also say “Pause” or “Pause hands-free mode”. Select **Resume** to continue. To end the session, select **Stop**, repeat the shortcut in the same composer, or say “Stop” or “Stop hands-free mode”. Stopping leaves submitted work running.

Hands-free mode skips dictionary replacements. If a transcript starts with `/`, K2 Code discards it, reminds you to send commands on screen, and keeps listening.

K2 Code checks the thread before accepting a spoken message. Hands-free mode pauses if K2 Code can’t confirm that the thread is idle and nothing needs your attention. This can happen when work is running or queued, a request is pending in this thread or a child thread, or a child thread is on another server. Spoken messages won’t steer a running task or wait in the queue.

Check the screen for the reason. Handle approvals, questions, and sign-ins there. If the queue is on hold, resume or clear it on screen. Then select **Resume**. For a remote child thread, send messages on screen instead. Moving the thread to another environment ends hands-free mode.

If a send goes unconfirmed, K2 Code checks with the server. If the screen still says delivery is uncertain, select **Resume** to check again. This checks the original message without resending it. If the connection drops, hands-free mode can stop before K2 Code confirms delivery. After reconnecting, check the thread before repeating your message.

If the turn ends without a readable reply or someone restarts it, hands-free mode pauses.

Keep the thread visible and the app in the foreground. Hiding the composer or switching away stops the session. Talking over a reply and the Nitro mobile client are not supported yet.

## Improve recognition and cleanup

- **Language & translation**: Pick a language or **Auto** (plus **Translate to English** where supported).
- **Personal & project dictionaries**: Add custom terms and common misspelling aliases in **Settings → Voice** (device-level) or scoped to a project/environment under **Advanced → Dictionary** (up to 100 combined entries; project entries take priority).
- **Silence filtering & filler removal**: Skip silence (on by default) and strip hesitation words.
- **Transcript cleanup** (off by default): Sends the finished transcript and surrounding draft text (never audio) to your [text generation model](./text-generation.md) (or a dedicated **Cleanup model**) to fix punctuation, numbers, and spoken self-corrections (optionally using a custom **Correction cue** like "scratch that"). Press **Skip** during cleanup to insert raw text.

## Microphones and testing

- **Microphone priority**: Rank built-in, wired, Bluetooth, and CarPlay (iOS) devices—K2 Code uses the first connected device in the list. On web and desktop the list is in **Settings → Voice → Advanced → Microphone**; on mobile it is in **Settings → Voice**.
- **Test**: Use **Test microphone** (local 10-second loopback, no transcription) to verify input, and **Test model** to preview raw transcription without cleanup.
- Browser recording requires **HTTPS** or `localhost`—for plain-HTTP remote servers, use the desktop app.
