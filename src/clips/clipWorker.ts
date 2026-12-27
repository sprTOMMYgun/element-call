/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

// Compresses the stream and keeps the last minute, away from the call's own
// thread so that the call stays smooth. See clipRecorder.ts for the other side.

import { ClipBuffer, clipSize, SoundClock, SourceClock } from "./clipBuffer";
import { type AudioInfo, type VideoInfo, writeMp4 } from "./mp4";

export type ToWorker =
  | { type: "video"; frames: ReadableStream<VideoFrame>; fps: number }
  | { type: "audio"; sound: ReadableStream<AudioData> }
  | { type: "save" };

export type FromWorker =
  | { type: "saved"; file: Blob; seconds: number }
  | { type: "empty" }
  | { type: "note"; text: string }
  | { type: "failed"; reason: string };

const VIDEO_BITRATE = 10_000_000;
const AUDIO_BITRATE = 192_000;
const KEY_FRAME_SECONDS = 2;

const say = (message: FromWorker): void => self.postMessage(message);
const note = (what: string, e: unknown): void =>
  say({ type: "note", text: `${what}: ${String(e)}` });
const seconds = (): number => performance.now() / 1000;
const buffer = new ClipBuffer();
const started = seconds();

// ---- Video ----

const VIDEO_CHOICES: Pick<
  VideoEncoderConfig,
  "codec" | "hardwareAcceleration"
>[] = (["prefer-hardware", "no-preference"] as const).flatMap(
  (hardwareAcceleration) =>
    ["avc1.64002a", "avc1.4d002a", "avc1.42002a"].map((codec) => ({
      codec,
      hardwareAcceleration,
    })),
);
let choice = 0;
let videoEncoder: VideoEncoder | undefined;
let videoInfo: VideoInfo | undefined;
let canvas: OffscreenCanvas | undefined;
let context: OffscreenCanvasRenderingContext2D | null = null;
let fps = 30;
let lastPicture = 0;
let lastKey = -Infinity;
const pictureClock = new SourceClock();
let videoReader: ReadableStreamDefaultReader<VideoFrame> | undefined;

/** Starts the first encoder that works, from `choice` on. */
async function startVideoEncoder(
  width: number,
  height: number,
): Promise<VideoEncoder | undefined> {
  for (; choice < VIDEO_CHOICES.length; choice++) {
    const config: VideoEncoderConfig = {
      ...VIDEO_CHOICES[choice],
      width,
      height,
      bitrate: VIDEO_BITRATE,
      framerate: fps,
      latencyMode: "realtime",
      avc: { format: "avc" },
    };
    const support = await VideoEncoder.isConfigSupported(config).catch(
      () => undefined,
    );
    if (!support?.supported) continue;
    const encoder: VideoEncoder = new VideoEncoder({
      output: (chunk, metadata) => {
        if (encoder !== videoEncoder) return;
        const description = metadata?.decoderConfig?.description;
        if (description !== undefined)
          videoInfo = { width, height, description: copyOf(description) };
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        buffer.addVideo({
          data,
          time: chunk.timestamp / 1e6,
          key: chunk.type === "key",
        });
      },
      error: (e) => {
        if (encoder !== videoEncoder) return;
        // Some graphics cards say yes and then can't; try the next choice
        note(`${VIDEO_CHOICES[choice].codec} stopped`, e);
        videoEncoder = undefined;
        buffer.clearVideo();
        choice++;
      },
    });
    encoder.configure(config);
    lastKey = -Infinity;
    return encoder;
  }
  say({ type: "failed", reason: "this browser can't record H.264 video" });
  return undefined;
}

function copyOf(source: AllowSharedBufferSource): Uint8Array {
  return ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength).slice()
    : new Uint8Array(source).slice();
}

function encodeCanvas(time: number): void {
  if (videoEncoder?.state !== "configured" || canvas === undefined) return;
  // The computer can't keep up: skip a picture rather than slow the call down
  if (videoEncoder.encodeQueueSize > 3) return;
  const key = time - lastKey >= KEY_FRAME_SECONDS;
  const picture = new VideoFrame(canvas, { timestamp: Math.round(time * 1e6) });
  try {
    videoEncoder.encode(picture, { keyFrame: key });
    if (key) lastKey = time;
  } finally {
    picture.close();
  }
}

async function recordVideo(frames: ReadableStream<VideoFrame>): Promise<void> {
  await videoReader?.cancel().catch(() => undefined);
  const reader = (videoReader = frames.getReader());
  while (true) {
    const { done, value: frame } = await reader.read();
    if (done) return;
    try {
      const { displayWidth: width, displayHeight: height } = frame;
      if (canvas === undefined) {
        // The size is fixed here; if the stream changes shape, it gets borders
        canvas = new OffscreenCanvas(...clipSize(width, height));
        context = canvas.getContext("2d", { alpha: false });
      }
      videoEncoder ??= await startVideoEncoder(canvas.width, canvas.height);
      if (videoEncoder === undefined) return;
      const arrival = seconds();
      lastPicture = arrival;
      const scale = Math.min(canvas.width / width, canvas.height / height);
      const w = Math.round(width * scale);
      const h = Math.round(height * scale);
      const x = (canvas.width - w) >> 1;
      const y = (canvas.height - h) >> 1;
      if (x > 1 || y > 1) context?.fillRect(0, 0, canvas.width, canvas.height);
      context?.drawImage(frame, x, y, w, h);
      encodeCanvas(pictureClock.toOurs(frame.timestamp / 1e6, arrival));
    } finally {
      frame.close();
    }
  }
}

// A still screen sends no pictures. Repeat the last one, so that the clip runs
// on and old pictures can be dropped.
setInterval(() => {
  const now = seconds();
  if (canvas !== undefined && now - lastPicture > 0.9)
    encodeCanvas(pictureClock.own(now));
}, 500);

// ---- Sound ----

interface Sound {
  encoder: AudioEncoder;
  info: AudioInfo;
  clock: SoundClock;
}
let sound: Sound | undefined;
let soundReader: ReadableStreamDefaultReader<AudioData> | undefined;

async function startSound(
  sampleRate: number,
  channels: number,
): Promise<Sound | undefined> {
  for (const codec of ["aac", "opus"] as const) {
    const config: AudioEncoderConfig = {
      codec: codec === "aac" ? "mp4a.40.2" : "opus",
      sampleRate,
      numberOfChannels: channels,
      bitrate: AUDIO_BITRATE,
    };
    const support = await AudioEncoder.isConfigSupported(config).catch(
      () => undefined,
    );
    if (!support?.supported) continue;
    const info: AudioInfo = {
      codec,
      sampleRate,
      channels,
      frameSize: codec === "aac" ? 1024 : sampleRate / 50,
    };
    const clock = new SoundClock(started, sampleRate);
    let pieces = 0;
    const encoder: AudioEncoder = new AudioEncoder({
      output: (chunk, metadata) => {
        if (encoder !== sound?.encoder) return;
        const description = metadata?.decoderConfig?.description;
        if (description !== undefined) info.description = copyOf(description);
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const time = clock.timeOf(pieces++ * info.frameSize);
        buffer.addAudio({ data, time, key: true });
      },
      error: (e) => {
        note("recording sound stopped", e);
        if (encoder !== sound?.encoder) return;
        sound = undefined;
        buffer.clearAudio();
      },
    });
    encoder.configure(config);
    return { encoder, info, clock };
  }
  return undefined;
}

function encodeSilence({ encoder, info }: Sound, samples: number): void {
  for (let left = samples; left > 0; left -= info.sampleRate) {
    const count = Math.min(left, info.sampleRate);
    const silence = new AudioData({
      format: "f32-planar",
      sampleRate: info.sampleRate,
      numberOfChannels: info.channels,
      numberOfFrames: count,
      timestamp: 0,
      data: new Float32Array(count * info.channels),
    });
    encoder.encode(silence);
    silence.close();
  }
}

async function recordSound(stream: ReadableStream<AudioData>): Promise<void> {
  await soundReader?.cancel().catch(() => undefined);
  const reader = (soundReader = stream.getReader());
  while (true) {
    const { done, value: piece } = await reader.read();
    if (done) return;
    try {
      const { sampleRate, numberOfChannels, numberOfFrames } = piece;
      if (
        sound === undefined ||
        sound.info.sampleRate !== sampleRate ||
        sound.info.channels !== numberOfChannels
      ) {
        const old = sound;
        sound = undefined;
        old?.encoder.close();
        buffer.clearAudio();
        sound = await startSound(sampleRate, numberOfChannels);
        if (sound === undefined) return;
      }
      const silence = sound.clock.add(numberOfFrames, seconds());
      if (silence === null) continue;
      if (silence > 0) encodeSilence(sound, silence);
      sound.encoder.encode(piece);
    } finally {
      piece.close();
    }
  }
}

// ---- Saving ----

async function save(): Promise<void> {
  const now = seconds();
  // Get the last pictures and sounds out of the encoders
  await Promise.all([
    videoEncoder?.state === "configured" ? videoEncoder.flush() : undefined,
    sound?.encoder.state === "configured" ? sound.encoder.flush() : undefined,
  ]).catch(() => undefined);
  lastKey = -Infinity; // After a flush the next picture has to be a key frame
  const clip = buffer.take(now);
  if (clip === null || videoInfo === undefined) {
    say({ type: "empty" });
    return;
  }
  const last = clip.video[clip.video.length - 1].time;
  const end = Math.max(now, last + 1 / fps);
  const file = writeMp4(
    { info: videoInfo, samples: clip.video },
    sound && { info: sound.info, samples: clip.audio },
    end,
  );
  say({ type: "saved", file, seconds: end - clip.video[0].time });
}

const failed = (e: unknown): void =>
  say({ type: "failed", reason: e instanceof Error ? e.message : String(e) });

self.onmessage = ({ data }: MessageEvent<ToWorker>): void => {
  switch (data.type) {
    case "video":
      fps = data.fps;
      recordVideo(data.frames).catch(failed);
      break;
    case "audio":
      recordSound(data.sound).catch((e) =>
        note("recording sound stopped", e),
      );
      break;
    case "save":
      save().catch(failed);
      break;
  }
};
