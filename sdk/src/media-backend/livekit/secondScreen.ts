/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import {
  LocalAudioTrack,
  type LocalTrack,
  type LocalTrackPublication,
  type Room as LivekitRoom,
  Track,
} from "livekit-client";

import { type VideoCaptureSettings } from "../../media-api";
import {
  screenShareCaptureOptions,
  screenSharePublishOptions,
} from "./publishOptions";
import { getLiveRooms } from "./liveQuality";

/** The sound that came with an added screen, to stop the two together. */
const soundOf = new WeakMap<LocalTrack, LocalTrack>();

const publicationsOf = (
  room: LivekitRoom,
  source: Track.Source,
): LocalTrackPublication[] =>
  [...room.localParticipant.trackPublications.values()].filter(
    (p) => p.source === source,
  );

/** The room we are sharing our screen in, if we are. */
const sharingRoom = (): LivekitRoom | undefined =>
  getLiveRooms().find(
    (room) => publicationsOf(room, Track.Source.ScreenShare).length > 0,
  );

/**
 * Asks for another screen and sends it beside the one being shared, as a
 * stream of its own. LiveKit's own switch only knows one screen share. Call
 * from a click: the browser won't show its picker otherwise. Does nothing
 * where no screen is being shared by the time one is picked.
 */
export async function shareAnotherScreen(
  capture?: VideoCaptureSettings,
): Promise<void> {
  const room = sharingRoom();
  if (room === undefined) return;
  const participant = room.localParticipant;
  const tracks = await participant.createScreenTracks({
    ...screenShareCaptureOptions({
      source: "screenShare",
      // The computer's sound is the same whichever screen it's shared with,
      // so sending it twice would only make it echo
      audio: publicationsOf(room, Track.Source.ScreenShareAudio).length === 0,
      capture,
    }),
    video: { displaySurface: "monitor" },
  });
  const stop = (): void => tracks.forEach((track) => track.stop());
  if (sharingRoom() !== room) {
    stop();
    return;
  }
  const sound = tracks.find((track) => track instanceof LocalAudioTrack);
  for (const track of tracks)
    if (sound !== undefined && track !== sound) soundOf.set(track, sound);
  try {
    await Promise.all(
      tracks.map(async (track) =>
        participant.publishTrack(track, screenSharePublishOptions(capture)),
      ),
    );
  } catch (e) {
    stop();
    throw e;
  }
}

/** Stops the screen that was added last, leaving the other one running. */
export async function stopLastScreen(): Promise<void> {
  const room = sharingRoom();
  const track =
    room && publicationsOf(room, Track.Source.ScreenShare).at(-1)?.track;
  if (!room || !track) return;
  const sound = soundOf.get(track);
  await room.localParticipant.unpublishTrack(track, true);
  if (sound) await room.localParticipant.unpublishTrack(sound, true);
}
