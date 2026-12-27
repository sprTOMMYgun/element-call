/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { type ClipSource, getClipSources } from "@element-hq/matrixrtc-sdk";
import { logger } from "matrix-js-sdk/lib/logger";

import ClipWorker from "./clipWorker?worker";
import { type FromWorker, type ToWorker } from "./clipWorker";

/** Not in TypeScript's own list yet (Chrome and Edge only). */
declare const MediaStreamTrackProcessor: new <T>(init: {
  track: MediaStreamTrack;
}) => { readable: ReadableStream<T> };

/** Whether this browser can record clips (Chrome and Edge). */
export const clipsSupported = (): boolean =>
  "MediaStreamTrackProcessor" in window &&
  "VideoEncoder" in window &&
  "AudioEncoder" in window;

const isLive = (track: MediaStreamTrack | undefined): boolean =>
  track?.readyState === "live";

/** The streams that can be clipped now: yours first. */
export function clipStreams(): ClipSource[] {
  return getClipSources()
    .filter((s) => s.source === "screenShare" && isLive(s.track))
    .sort((a, b) => Number(b.isLocal) - Number(a.isLocal));
}

/** What belongs in a clip of this stream: its own sound and all voices. */
export function clipSounds(stream: ClipSource): ClipSource[] {
  return getClipSources().filter(
    (s) =>
      isLive(s.track) &&
      (s.source === "microphone" ||
        (s.source === "screenShareAudio" && s.identity === stream.identity)),
  );
}

export interface Clip {
  file: Blob;
  seconds: number;
}

/** Keeps the last minute of one stream until stopped. */
export class ClipRecorder {
  private readonly worker = new ClipWorker();
  private readonly context = new AudioContext({ sampleRate: 48_000 });
  private readonly mixer: AudioNode;
  private readonly mixed: MediaStreamTrack;
  private readonly connected = new Map<
    string,
    { track: MediaStreamTrack; source: AudioNode; gain: GainNode }
  >();
  private readonly timer: ReturnType<typeof setInterval>;
  private videoTrack: MediaStreamTrack | undefined;
  private saving:
    | { resolve: (clip: Clip | null) => void; reject: (e: Error) => void }
    | undefined;

  public constructor(
    private readonly stream: ClipSource,
    private readonly onFailed: (reason: string) => void,
  ) {
    this.worker.onmessage = (e: MessageEvent<FromWorker>): void =>
      this.receive(e.data);
    this.worker.onerror = (e): void =>
      this.receive({ type: "failed", reason: e.message });

    // Many voices at once can add up to too loud
    const limiter = this.context.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    const output = this.context.createMediaStreamDestination();
    limiter.connect(output);
    this.mixer = limiter;
    this.mixed = output.stream.getAudioTracks()[0];
    const sound = new MediaStreamTrackProcessor<AudioData>({
      track: this.mixed,
    }).readable;
    this.send({ type: "audio", sound }, [sound]);

    document.addEventListener("pointerdown", this.wake);
    this.sync();
    this.timer = setInterval(this.sync, 500);
  }

  private send(message: ToWorker, transfer: Transferable[] = []): void {
    this.worker.postMessage(message, transfer);
  }

  private receive(message: FromWorker): void {
    if (message.type === "note") {
      logger.warn(`Clips: ${message.text}`);
      return;
    }
    const { saving } = this;
    this.saving = undefined;
    switch (message.type) {
      case "saved":
        saving?.resolve({ file: message.file, seconds: message.seconds });
        break;
      case "empty":
        saving?.resolve(null);
        break;
      case "failed":
        saving?.reject(new Error(message.reason));
        this.onFailed(message.reason);
        break;
    }
  }

  /** Browsers may hold audio back until there has been a click. */
  private readonly wake = (): void => {
    if (this.context.state === "suspended")
      void this.context.resume().catch(() => undefined);
  };

  /** Follows people joining, leaving, muting, and changing volume. */
  private readonly sync = (): void => {
    this.wake();
    const { track } = this.stream;
    if (track !== undefined && isLive(track) && track !== this.videoTrack) {
      this.videoTrack = track;
      const frames = new MediaStreamTrackProcessor<VideoFrame>({ track })
        .readable;
      const fps = (track.getSettings().frameRate ?? 30) > 31 ? 60 : 30;
      this.send({ type: "video", frames, fps }, [frames]);
    }

    const wanted = new Map(clipSounds(this.stream).map((s) => [s.id, s]));
    for (const [id, { track, source, gain }] of this.connected)
      if (wanted.get(id)?.track !== track) {
        source.disconnect();
        gain.disconnect();
        this.connected.delete(id);
      }
    for (const [id, sound] of wanted) {
      const volume = sound.muted ? 0 : sound.volume;
      let entry = this.connected.get(id);
      if (entry === undefined) {
        const source = this.context.createMediaStreamSource(
          new MediaStream([sound.track!]),
        );
        const gain = this.context.createGain();
        gain.gain.value = volume;
        source.connect(gain).connect(this.mixer);
        entry = { track: sound.track!, source, gain };
        this.connected.set(id, entry);
      }
      if (entry.gain.gain.value !== volume) entry.gain.gain.value = volume;
    }
  };

  /** The last minute as an MP4 file; null if there's nothing yet. */
  public async save(): Promise<Clip | null> {
    if (this.saving !== undefined) throw new Error("already saving a clip");
    return new Promise((resolve, reject) => {
      this.saving = { resolve, reject };
      this.send({ type: "save" });
    });
  }

  /** Stops recording and forgets everything. */
  public stop(): void {
    clearInterval(this.timer);
    document.removeEventListener("pointerdown", this.wake);
    this.worker.terminate();
    this.saving?.reject(new Error("the stream ended"));
    this.saving = undefined;
    this.mixed.stop();
    void this.context.close();
  }
}
