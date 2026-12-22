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

const CHANNEL_SWAP = "channel-swap";
let swapContext: AudioContext | undefined;

/** Crosses the microphone's left and right channels over before sending. */
function channelSwapProcessor(): TrackProcessor<
  Track.Kind.Audio,
  AudioProcessorOptions
> {
  let nodes: AudioNode[] = [];
  const teardown = (): void => {
    nodes.forEach((n) => n.disconnect());
    nodes = [];
  };
  const processor: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: CHANNEL_SWAP,
    init: async ({ track, audioContext }) => {
      teardown();
      const source = audioContext.createMediaStreamSource(
        new MediaStream([track]),
      );
      const splitter = audioContext.createChannelSplitter(2);
      const merger = audioContext.createChannelMerger(2);
      const out = audioContext.createMediaStreamDestination();
      out.channelCount = 2;
      source.connect(splitter);
      splitter.connect(merger, 0, 1); // left in -> right out
      splitter.connect(merger, 1, 0); // right in -> left out
      merger.connect(out);
      nodes = [source, splitter, merger, out];
      processor.processedTrack = out.stream.getAudioTracks()[0];
      if (audioContext.state === "suspended") await audioContext.resume();
    },
    restart: async (opts) => processor.init(opts),
    destroy: async () => teardown(),
  };
  return processor;
}

/**
 * Turns the left/right swap on the microphone being sent on or off. Safe to
 * call repeatedly: does nothing when the microphone is already as asked.
 */
export async function setMicrophoneChannelSwap(on: boolean): Promise<void> {
  for (const room of liveRooms) {
    const track = room.localParticipant.getTrackPublication(
      Track.Source.Microphone,
    )?.track;
    if (!(track instanceof LocalAudioTrack)) continue;
    const active = track.getProcessor()?.name === CHANNEL_SWAP;
    // Only a microphone really capturing two channels can be swapped; a mono
    // one would end up on one side only.
    const twoChannels =
      (track.mediaStreamTrack.getSettings().channelCount ?? 1) >= 2;
    if (on && !twoChannels) on = false;
    if (on && !active) {
      swapContext ??= new AudioContext({ latencyHint: "interactive" });
      await track.setAudioContext(swapContext);
      await track.setProcessor(channelSwapProcessor());
    } else if (!on && active) {
      await track.stopProcessor();
    }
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
