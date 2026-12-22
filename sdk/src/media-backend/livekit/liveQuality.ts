/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import {
  LocalAudioTrack,
  LocalVideoTrack,
  type Room as LivekitRoom,
  Track,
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
}

/** The microphone track being sent now, if any. */
export function getLiveMicrophone(): LiveMicrophone | undefined {
  for (const room of liveRooms) {
    const track = room.localParticipant.getTrackPublication(
      Track.Source.Microphone,
    )?.track;
    if (track instanceof LocalAudioTrack) return track;
  }
  return undefined;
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
