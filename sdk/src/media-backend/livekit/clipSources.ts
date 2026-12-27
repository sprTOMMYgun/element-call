/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { type Room as LivekitRoom, RoomEvent } from "livekit-client";

import { type MediaSource } from "../../media-api";

/** A track in the call, as the clip recorder needs it. */
export interface ClipSource {
  readonly id: string;
  readonly source: MediaSource;
  /** Whose it is. */
  readonly identity: string;
  readonly isLocal: boolean;
  /** What is playing or being sent now (after decryption and effects). */
  readonly track: MediaStreamTrack | undefined;
  readonly muted: boolean;
  /** How loud you have set it, 1 being normal. */
  readonly volume: number;
}

const sources = new Set<ClipSource>();

/** Adds a track; it is taken out when the returned function runs. */
export function registerClipSource(source: ClipSource): () => void {
  sources.add(source);
  return (): void => {
    sources.delete(source);
  };
}

/** Everything that can be recorded now: yours and other people's. */
export function getClipSources(): ClipSource[] {
  return [...sources];
}

/** Tells others in the call that this browser keeps the last minute. */
const TOPIC = "uk.panzermaus.clips";
const rooms = new Set<LivekitRoom>();
const listeners = new Set<(identity: string, on: boolean) => void>();

/** Called for each room we publish to. */
export function registerClipNotices(room: LivekitRoom): () => void {
  // Stand-in rooms (in tests) may not emit events; nothing to listen to then.
  if (typeof room.on !== "function") return (): void => {};
  const onData = (
    payload: Uint8Array,
    participant?: { identity: string },
    _kind?: unknown,
    topic?: string,
  ): void => {
    if (topic !== TOPIC || participant === undefined) return;
    try {
      const message = JSON.parse(new TextDecoder().decode(payload)) as {
        on?: unknown;
      } | null;
      if (typeof message?.on !== "boolean") return;
      const { on } = message;
      listeners.forEach((l) => l(participant.identity, on));
    } catch {
      // not ours
    }
  };
  rooms.add(room);
  room.on(RoomEvent.DataReceived, onData);
  return (): void => {
    rooms.delete(room);
    room.off(RoomEvent.DataReceived, onData);
  };
}

export function onClipNotice(
  listener: (identity: string, on: boolean) => void,
): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

export async function sendClipNotice(on: boolean): Promise<void> {
  const data = new TextEncoder().encode(JSON.stringify({ on }));
  for (const room of rooms)
    await room.localParticipant.publishData(data, {
      reliable: true,
      topic: TOPIC,
    });
}
