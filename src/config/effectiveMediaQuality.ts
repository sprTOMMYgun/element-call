/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import { Config } from "./Config";
import { type ResolvedConfigOptions } from "./ConfigOptions";
import {
  audioBitrateSetting,
  audioStereoSetting,
} from "../settings/settings";

/** Opus bitrate when config.json sets none: LiveKit's "music" preset. */
export const OFFICIAL_AUDIO_BITRATE = 48_000;

/** The server's audio choices, with the official defaults where config.json is silent. */
export function serverAudio(): { bitrate: number; stereo: boolean } {
  const audio = Config.get().media_quality.audio;
  return {
    bitrate: audio?.max_bitrate ?? OFFICIAL_AUDIO_BITRATE,
    stereo: audio?.stereo ?? false,
  };
}

/**
 * config.json's media quality with this browser's audio choices from the
 * Quality menu on top. Read when joining a call.
 */
export function effectiveMediaQuality(): ResolvedConfigOptions["media_quality"] {
  const mq = Config.get().media_quality;
  const bitrate = audioBitrateSetting.getValue();
  const stereo = audioStereoSetting.getValue();
  if (bitrate === null && stereo === null) return mq;
  return {
    ...mq,
    audio: {
      ...mq.audio,
      ...(bitrate !== null && { max_bitrate: bitrate }),
      ...(stereo !== null && { stereo }),
    },
  };
}
