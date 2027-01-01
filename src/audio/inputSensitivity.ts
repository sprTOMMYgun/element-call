/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import {
  getLiveMicrophone,
  isSoundPlaying,
  resumeLiveAudio,
} from "@element-hq/matrixrtc-sdk";

import { inputSensitivitySetting } from "../settings/settings";

/** Lowest level the meter shows, in dBFS. */
export const MIN_LEVEL = -100;
/** How long the gate stays open after the voice drops below the threshold. */
const HOLD_MS = 300;
const TICK_MS = 20;

let level = MIN_LEVEL;
let measuring = false;
let context: AudioContext | undefined;

/** The microphone's current level in dBFS, for the Quality menu's meter. */
export function currentInputLevel(): number {
  return level;
}

/** Whether the meter is actually hearing the microphone. */
export function inputMeterRunning(): boolean {
  return measuring;
}

/**
 * Starts the audio engines (the meter's, and the channel swap's). Browsers only
 * let audio start after a click, so this is called from clicks in the Quality
 * menu.
 */
export function primeInputMeter(): void {
  context ??= new AudioContext();
  if (context.state === "suspended") void context.resume();
  resumeLiveAudio();
}

/**
 * Discord-style input sensitivity: while a threshold is set, the microphone
 * is only sent when it is louder than the threshold (with a short hold so the
 * ends of words aren't cut). Like Element Call's own level meter, it measures
 * its own capture of the same microphone, so it hears the microphone whatever
 * is done to the track being sent. While it can't measure, it never holds the
 * microphone shut, and it never touches a muted microphone.
 */
export function startInputSensitivity(): () => void {
  let analyser: AnalyserNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let stream: MediaStream | undefined;
  let streamDevice: string | undefined;
  let opening = false;
  let lastLoud = 0;
  let closedByUs = false;
  const samples = new Float32Array(2048);

  const releaseCapture = (): void => {
    source?.disconnect();
    stream?.getTracks().forEach((t) => t.stop());
    source = undefined;
    stream = undefined;
    streamDevice = undefined;
    measuring = false;
  };

  const openCapture = (deviceId: string | undefined): void => {
    if (opening) return;
    opening = true;
    releaseCapture();
    navigator.mediaDevices
      .getUserMedia({
        audio: {
          ...(deviceId && { deviceId: { exact: deviceId } }),
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      })
      .then((s) => {
        stream = s;
        streamDevice = deviceId ?? "";
      })
      .catch((e: unknown) => console.warn("Input sensitivity can't open the microphone", e))
      .finally(() => {
        opening = false;
      });
  };

  const reopen = (track: MediaStreamTrack): void => {
    if (closedByUs) track.enabled = true;
    closedByUs = false;
  };

  const tick = (): void => {
    const threshold = inputSensitivitySetting.getValue();
    const mic = getLiveMicrophone();
    if (!mic || threshold === null) {
      if (mic) reopen(mic.mediaStreamTrack);
      releaseCapture();
      level = MIN_LEVEL;
      return;
    }
    const track = mic.mediaStreamTrack;

    // Our own capture of the device being sent.
    const deviceId = mic.deviceId;
    if (stream === undefined || streamDevice !== (deviceId ?? "")) {
      if (stream === undefined || !opening) openCapture(deviceId);
    }
    if (stream && context && !source) {
      analyser ??= context.createAnalyser();
      analyser.fftSize = samples.length;
      source = context.createMediaStreamSource(stream);
      source.connect(analyser);
    }
    measuring =
      source !== undefined && context !== undefined && context.state === "running";
    if (!measuring) {
      // Can't hear the microphone, so never hold it shut.
      level = MIN_LEVEL;
      reopen(track);
      return;
    }

    analyser!.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    const rms = Math.sqrt(sum / samples.length);
    level = Math.max(MIN_LEVEL, rms > 0 ? 20 * Math.log10(rms) : MIN_LEVEL);

    if (mic.isMuted) {
      // Muting is the user's: leave it alone.
      closedByUs = false;
      return;
    }
    const now = performance.now();
    // Soundboard sounds go out with the microphone, so they need it open too
    if (level >= threshold || isSoundPlaying()) lastLoud = now;
    const open = now - lastLoud < HOLD_MS;
    if (open) {
      reopen(track);
    } else if (track.enabled) {
      track.enabled = false;
      closedByUs = true;
    }
  };

  const timer = setInterval(tick, TICK_MS);
  return (): void => {
    clearInterval(timer);
    const mic = getLiveMicrophone();
    if (closedByUs && mic && !mic.isMuted) mic.mediaStreamTrack.enabled = true;
    releaseCapture();
    level = MIN_LEVEL;
  };
}
