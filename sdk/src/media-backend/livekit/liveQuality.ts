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
  Track,
  type TrackProcessor,
} from "livekit-client";

/** The LiveKit rooms we are publishing to right now (one per transport). */
const liveRooms = new Set<LivekitRoom>();

/** Called by the Publisher: the room joins the set, and leaves it when the returned function runs. */
export function registerLiveRoom(room: LivekitRoom): () => void {
  liveRooms.add(room);
  return (): void => {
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
        deviceId:
          deviceId ?? track.mediaStreamTrack.getSettings().deviceId,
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

type ChannelProcessor = TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> & {
  options: ChannelOptions;
  /** Where soundboard sounds are mixed into the microphone. */
  bus?: GainNode;
  /** The Crunch effect (a bit-crusher) on everything sent. */
  crusher?: WaveShaperNode;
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
 * Swaps and/or silences a stereo microphone's channels, and mixes soundboard
 * sounds in, before sending. A mono microphone passes through unchanged.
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
      // Sounds join the microphone first, so the channel switches and Crunch
      // apply to them as well.
      const bus = audioContext.createGain();
      const mix = audioContext.createGain();
      mix.channelCount = stereo ? 2 : 1;
      mix.channelCountMode = "explicit";
      source.connect(mix);
      bus.connect(mix);
      const crusher = audioContext.createWaveShaper();
      crusher.curve = crushCurve(crunch);
      crusher.connect(out);
      if (stereo) {
        const splitter = audioContext.createChannelSplitter(2);
        const merger = audioContext.createChannelMerger(2);
        // One gain per output channel: 1 sends it, 0 silences it.
        const leftGain = audioContext.createGain();
        const rightGain = audioContext.createGain();
        leftGain.gain.value = options.left ? 1 : 0;
        rightGain.gain.value = options.right ? 1 : 0;
        mix.connect(splitter);
        splitter.connect(leftGain, options.swap ? 1 : 0);
        splitter.connect(rightGain, options.swap ? 0 : 1);
        leftGain.connect(merger, 0, 0);
        rightGain.connect(merger, 0, 1);
        merger.connect(crusher);
        nodes.push(splitter, leftGain, rightGain, merger);
      } else {
        mix.connect(crusher);
      }
      nodes.push(source, bus, mix, crusher, out);
      processor.bus = bus;
      processor.crusher = crusher;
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
    if (processor?.crusher) processor.crusher.curve = crushCurve(crunch);
  }
}

/**
 * Plays a sound into the microphone being sent, so everyone in the call hears
 * it, whatever app they use. Needs an unmuted microphone.
 */
export async function playIntoMicrophone(
  buffer: AudioBuffer,
  volume: number,
): Promise<"played" | "muted" | "no-microphone"> {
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
    player.onended = (): void => gain.disconnect();
    player.start();
    return "played";
  }
  return "no-microphone";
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
      const track = participant.getTrackPublication(
        Track.Source.ScreenShare,
      )?.track;
      if (track instanceof LocalVideoTrack) {
        const { width, height, frameRate, maxBitrate } = update.screenShare;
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
