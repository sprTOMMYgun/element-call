/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import {
  type AudioProcessorOptions,
  LocalAudioTrack,
  LocalVideoTrack,
  type Room as LivekitRoom,
  RoomEvent,
  Track,
  type TrackProcessor,
} from "livekit-client";

import { registerClipNotices } from "./clipSources";

/** The LiveKit rooms we are publishing to right now (one per transport). */
const liveRooms = new Set<LivekitRoom>();

export const getLiveRooms = (): LivekitRoom[] => [...liveRooms];

/** Called by the Publisher: the room joins the set, and leaves it when the returned function runs. */
export function registerLiveRoom(room: LivekitRoom): () => void {
  liveRooms.add(room);
  const stopListening = listenForSoundboard(room);
  const stopClipNotices = registerClipNotices(room);
  return (): void => {
    stopListening();
    stopClipNotices();
    liveRooms.delete(room);
  };
}

/** The microphone being sent, as the input sensitivity gate needs it. */
export interface LiveMicrophone {
  readonly mediaStreamTrack: MediaStreamTrack;
  readonly isMuted: boolean;
  /** The microphone device in use, if known. */
  readonly deviceId: string | undefined;
}

/** The microphone track being sent now, if any. */
export function getLiveMicrophone(): LiveMicrophone | undefined {
  for (const room of liveRooms) {
    const track = room.localParticipant.getTrackPublication(
      Track.Source.Microphone,
    )?.track;
    if (track instanceof LocalAudioTrack) {
      const wanted = track.constraints?.deviceId;
      const deviceId =
        typeof wanted === "string"
          ? wanted
          : typeof wanted === "object" && !Array.isArray(wanted)
            ? ((wanted.exact ?? wanted.ideal) as string | undefined)
            : undefined;
      return {
        get mediaStreamTrack(): MediaStreamTrack {
          return track.mediaStreamTrack;
        },
        get isMuted(): boolean {
          return track.isMuted;
        },
        deviceId: deviceId ?? track.mediaStreamTrack.getSettings().deviceId,
      };
    }
  }
  return undefined;
}

/** Starts the channel swap's audio engine; call from a click. */
export function resumeLiveAudio(): void {
  if (swapContext?.state === "suspended") void swapContext.resume();
}

const CHANNEL_TOOLS = "channel-tools";
let swapContext: AudioContext | undefined;

/** What to do with a stereo microphone's two channels before sending. */
export interface ChannelOptions {
  /** Cross left and right over (for a mic mounted upside down). */
  swap: boolean;
  /** Send the left channel (after any swap). */
  left: boolean;
  /** Send the right channel (after any swap). */
  right: boolean;
}

const sameChannels = (a: ChannelOptions, b: ChannelOptions): boolean =>
  a.swap === b.swap && a.left === b.left && a.right === b.right;

type ChannelProcessor = TrackProcessor<
  Track.Kind.Audio,
  AudioProcessorOptions
> & {
  options: ChannelOptions;
  /** Where soundboard sounds are mixed into the microphone. */
  bus?: GainNode;
  /** The Crunch effects (bit-crushers): on what's sent, and on your own local copy. */
  crushers?: WaveShaperNode[];
  context?: AudioContext;
};

/** How much Crunch is applied, 0 (off) to 1 (maximum). */
let crunch = 0;

/** A stepped curve that crushes the audio to fewer bits the higher `amount` is. */
function crushCurve(amount: number): Float32Array<ArrayBuffer> | null {
  if (amount <= 0) return null;
  const bits = 16 - amount * 14; // 16 bits (clean) down to 2 bits (destroyed)
  const steps = Math.pow(2, bits) / 2;
  const curve = new Float32Array(new ArrayBuffer(65536 * 4));
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  return curve;
}

/** Once a sound has been played, the microphone keeps its mixer for the call. */
let mixerWanted = false;
let lastOptions: ChannelOptions = { swap: false, left: true, right: true };

/**
 * Builds: input -> [stereo: swap + left/right gains] -> crusher -> output.
 * Returns the crusher so its curve can change live.
 */
function channelChain(
  ctx: AudioContext,
  input: AudioNode,
  output: AudioNode,
  stereo: boolean,
  options: ChannelOptions,
  nodes: AudioNode[],
): WaveShaperNode {
  const crusher = ctx.createWaveShaper();
  crusher.curve = crushCurve(crunch);
  crusher.connect(output);
  if (stereo) {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    // One gain per output channel: 1 sends it, 0 silences it.
    const leftGain = ctx.createGain();
    const rightGain = ctx.createGain();
    leftGain.gain.value = options.left ? 1 : 0;
    rightGain.gain.value = options.right ? 1 : 0;
    input.connect(splitter);
    splitter.connect(leftGain, options.swap ? 1 : 0);
    splitter.connect(rightGain, options.swap ? 0 : 1);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);
    merger.connect(crusher);
    nodes.push(splitter, leftGain, rightGain, merger);
  } else {
    input.connect(crusher);
  }
  nodes.push(crusher);
  return crusher;
}

/**
 * The microphone processor: swaps and/or silences a stereo microphone's
 * channels, mixes soundboard sounds in first (so those settings and Crunch
 * apply to them too), and plays your own sounds back to you through the same
 * effects, so you hear what everyone else hears.
 */
function channelProcessor(options: ChannelOptions): ChannelProcessor {
  let nodes: AudioNode[] = [];
  const teardown = (): void => {
    nodes.forEach((n) => n.disconnect());
    nodes = [];
  };
  const processor: ChannelProcessor = {
    name: CHANNEL_TOOLS,
    options,
    init: async ({ track, audioContext }) => {
      teardown();
      const stereo = (track.getSettings().channelCount ?? 1) >= 2;
      const source = audioContext.createMediaStreamSource(
        new MediaStream([track]),
      );
      const out = audioContext.createMediaStreamDestination();
      out.channelCount = stereo ? 2 : 1;
      const bus = audioContext.createGain();
      // What's sent: microphone + sounds.
      const mix = audioContext.createGain();
      mix.channelCount = stereo ? 2 : 1;
      mix.channelCountMode = "explicit";
      source.connect(mix);
      bus.connect(mix);
      const sentCrusher = channelChain(
        audioContext,
        mix,
        out,
        stereo,
        options,
        nodes,
      );
      // Your own copy: the sounds only (not your voice), same effects.
      const monitorIn = audioContext.createGain();
      monitorIn.channelCount = stereo ? 2 : 1;
      monitorIn.channelCountMode = "explicit";
      bus.connect(monitorIn);
      const monitorCrusher = channelChain(
        audioContext,
        monitorIn,
        audioContext.destination,
        stereo,
        options,
        nodes,
      );
      nodes.push(source, bus, mix, monitorIn, out);
      processor.bus = bus;
      processor.crushers = [sentCrusher, monitorCrusher];
      processor.context = audioContext;
      processor.processedTrack = out.stream.getAudioTracks()[0];
      if (audioContext.state === "suspended") await audioContext.resume();
    },
    restart: async (opts) => processor.init(opts),
    destroy: async () => teardown(),
  };
  return processor;
}

/**
 * Applies channel options (swap, left on/off, right on/off) to the microphone
 * being sent. Safe to call repeatedly: does nothing when already as asked.
 * Channel options only act on a microphone really capturing two channels.
 */
export async function setMicrophoneChannels(
  options: ChannelOptions,
): Promise<void> {
  lastOptions = options;
  for (const room of liveRooms) {
    const track = room.localParticipant.getTrackPublication(
      Track.Source.Microphone,
    )?.track;
    if (!(track instanceof LocalAudioTrack)) continue;
    const current = track.getProcessor() as ChannelProcessor | undefined;
    const active = current?.name === CHANNEL_TOOLS;
    const twoChannels =
      (track.mediaStreamTrack.getSettings().channelCount ?? 1) >= 2;
    const needed =
      mixerWanted ||
      crunch > 0 ||
      (twoChannels && (options.swap || !options.left || !options.right));
    if (needed && !(active && sameChannels(current.options, options))) {
      swapContext ??= new AudioContext({ latencyHint: "interactive" });
      await track.setAudioContext(swapContext);
      await track.setProcessor(channelProcessor(options));
    } else if (!needed && active) {
      await track.stopProcessor();
    }
  }
}

/**
 * Sets the Crunch effect on everything sent (voice and soundboard), 0 to 1.
 * Changes straight away.
 */
export async function setMicrophoneCrunch(amount: number): Promise<void> {
  crunch = Math.min(1, Math.max(0, amount));
  await setMicrophoneChannels(lastOptions);
  for (const room of liveRooms) {
    const track = room.localParticipant.getTrackPublication(
      Track.Source.Microphone,
    )?.track;
    if (!(track instanceof LocalAudioTrack)) continue;
    const processor = track.getProcessor() as ChannelProcessor | undefined;
    processor?.crushers?.forEach((c) => {
      c.curve = crushCurve(crunch);
    });
  }
}

/** When the sound being played into the microphone finishes (performance.now() time). */
let soundUntil = 0;

/** Whether one of your sounds is going into the microphone now. */
export const isSoundPlaying = (): boolean => performance.now() < soundUntil;

/** A sound being played into the microphone. */
export interface PlayingSound {
  /** Resolves when the sound has finished or been stopped. */
  ended: Promise<void>;
  /** Stops it at once. */
  stop: () => void;
}

/**
 * Plays a sound into the microphone being sent, so everyone in the call hears
 * it, whatever app they use; you hear it too, through the same effects.
 * Needs an unmuted microphone.
 */
export async function playIntoMicrophone(
  buffer: AudioBuffer,
  volume: number,
): Promise<PlayingSound | "muted" | "no-microphone"> {
  const mic = getLiveMicrophone();
  if (!mic) return "no-microphone";
  if (mic.isMuted) return "muted";
  mixerWanted = true;
  await setMicrophoneChannels(lastOptions);
  for (const room of liveRooms) {
    const track = room.localParticipant.getTrackPublication(
      Track.Source.Microphone,
    )?.track;
    if (!(track instanceof LocalAudioTrack)) continue;
    const processor = track.getProcessor() as ChannelProcessor | undefined;
    const ctx = processor?.context;
    if (!processor?.bus || !ctx) continue;
    if (ctx.state === "suspended") await ctx.resume();
    const player = ctx.createBufferSource();
    player.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    player.connect(gain);
    gain.connect(processor.bus);
    const ended = new Promise<void>((resolve) => {
      player.onended = (): void => {
        gain.disconnect();
        resolve();
      };
    });
    player.start();
    soundUntil = performance.now() + buffer.duration * 1000;
    return {
      ended,
      stop: (): void => {
        soundUntil = 0;
        try {
          player.stop();
        } catch {
          // already stopped
        }
      },
    };
  }
  return "no-microphone";
}

/** Soundboard messages between everyone in the call, over LiveKit's data channel. */
const SOUNDBOARD_TOPIC = "uk.panzermaus.soundboard";
const soundboardListeners = new Set<(message: unknown) => void>();

function listenForSoundboard(room: LivekitRoom): () => void {
  // Stand-in rooms (in tests) may not emit events; nothing to listen to then.
  if (typeof room.on !== "function") return (): void => {};
  const onData = (
    payload: Uint8Array,
    _participant?: unknown,
    _kind?: unknown,
    topic?: string,
  ): void => {
    if (topic !== SOUNDBOARD_TOPIC) return;
    try {
      const message: unknown = JSON.parse(new TextDecoder().decode(payload));
      soundboardListeners.forEach((l) => l(message));
    } catch {
      // not ours
    }
  };
  room.on(RoomEvent.DataReceived, onData);
  return (): void => {
    room.off(RoomEvent.DataReceived, onData);
  };
}

/** Calls `listener` with each soundboard message from others in the call. */
export function onSoundboardMessage(
  listener: (message: unknown) => void,
): () => void {
  soundboardListeners.add(listener);
  return (): void => {
    soundboardListeners.delete(listener);
  };
}

/** Sends a soundboard message to everyone else in the call. */
export async function sendSoundboardMessage(message: unknown): Promise<void> {
  const data = new TextEncoder().encode(JSON.stringify(message));
  for (const room of liveRooms) {
    await room.localParticipant.publishData(data, {
      reliable: true,
      topic: SOUNDBOARD_TOPIC,
    });
  }
}

/** Quality to apply to tracks that are already being sent. */
export interface LiveQualityUpdate {
  screenShare?: {
    width: number;
    height: number;
    frameRate: number;
    maxBitrate?: number;
  };
  microphone?: {
    maxBitrate?: number;
    /** Restarts the microphone with these switches (a brief blip), if it isn't muted. */
    processing?: {
      echoCancellation: boolean;
      noiseSuppression: boolean;
      autoGainControl: boolean;
      channelCount?: number;
    };
  };
}

async function setEncoding(
  sender: RTCRtpSender | undefined,
  maxBitrate?: number,
  maxFramerate?: number,
): Promise<void> {
  if (!sender) return;
  const params = sender.getParameters();
  if (!params.encodings?.length) return;
  for (const encoding of params.encodings) {
    if (maxBitrate !== undefined) encoding.maxBitrate = maxBitrate;
    if (maxFramerate !== undefined) encoding.maxFramerate = maxFramerate;
  }
  await sender.setParameters(params);
}

/**
 * Applies quality changes to the microphone and screen share being sent now,
 * without leaving the call or restarting the share. Resolves with what it
 * changed; anything not running is left for the next join or share, which
 * reads the same settings.
 */
export async function applyLiveQuality(
  update: LiveQualityUpdate,
): Promise<string[]> {
  const changed: string[] = [];
  for (const room of liveRooms) {
    const participant = room.localParticipant;

    if (update.screenShare) {
      const { width, height, frameRate, maxBitrate } = update.screenShare;
      // There can be two, one for each monitor
      for (const { source, track } of participant.trackPublications.values()) {
        if (
          source !== Track.Source.ScreenShare ||
          !(track instanceof LocalVideoTrack)
        )
          continue;
        await track.mediaStreamTrack.applyConstraints({
          width: { max: width },
          height: { max: height },
          frameRate: { max: frameRate },
        });
        await setEncoding(track.sender, maxBitrate, frameRate);
        changed.push("screen share");
      }
    }

    if (update.microphone) {
      const track = participant.getTrackPublication(
        Track.Source.Microphone,
      )?.track;
      if (track instanceof LocalAudioTrack) {
        const { maxBitrate, processing } = update.microphone;
        if (maxBitrate !== undefined) {
          await setEncoding(track.sender, maxBitrate);
          changed.push("microphone bitrate");
        }
        if (processing && !track.isMuted) {
          const deviceId = track.mediaStreamTrack.getSettings().deviceId;
          await track.restartTrack({
            ...(deviceId && { deviceId: { exact: deviceId } }),
            ...processing,
          });
          changed.push("microphone processing");
        }
      }
    }
  }
  return changed;
}
