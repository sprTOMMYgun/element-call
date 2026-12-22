/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import { getLiveMicrophone } from "@element-hq/matrixrtc-sdk";

import { inputSensitivitySetting } from "../settings/settings";

/** Lowest level the meter shows, in dBFS. */
export const MIN_LEVEL = -100;
/** How long the gate stays open after the voice drops below the threshold. */
const HOLD_MS = 300;
const TICK_MS = 20;

let level = MIN_LEVEL;
let context: AudioContext | undefined;

/**
 * Creates and starts the measuring audio engine. Browsers only let audio start
 * after a click, so call this from one (the Input sensitivity switch does).
 */
export function primeInputMeter(): void {
  context ??= new AudioContext();
  if (context.state === "suspended") void context.resume();
}

/** The microphone's current level in dBFS, for the Quality menu's meter. */
export function currentInputLevel(): number {
  return level;
}

/**
 * Discord-style input sensitivity: while a threshold is set, the microphone
 * only sends sound when it is louder than the threshold (plus a short hold so
 * the ends of words aren't cut). It measures a copy of the microphone, so the
 * meter keeps working while the gate is closed, and never touches a muted
 * microphone. Returns a function that stops it and reopens the gate.
 */
export function startInputSensitivity(): () => void {
  let analyser: AnalyserNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let copy: MediaStreamTrack | undefined;
  let measuredId: string | undefined;
  let lastLoud = 0;
  let closedByUs = false;
  const samples = new Float32Array(2048);

  const release = (): void => {
    source?.disconnect();
    copy?.stop();
    source = undefined;
    copy = undefined;
    measuredId = undefined;
  };

  const tick = (): void => {
    const mic = getLiveMicrophone();
    if (!mic) {
      release();
      level = MIN_LEVEL;
      closedByUs = false;
      return;
    }
    const track = mic.mediaStreamTrack;

    // Measure a copy, which the gate never switches off. A restarted
    // microphone (new device, changed switches) gets a fresh copy.
    if (track.id !== measuredId) {
      release();
      context ??= new AudioContext();
      analyser ??= context.createAnalyser();
      analyser.fftSize = samples.length;
      copy = track.clone();
      copy.enabled = true;
      source = context.createMediaStreamSource(new MediaStream([copy]));
      source.connect(analyser);
      measuredId = track.id;
    }
    if (context?.state === "suspended") void context.resume();

    if (context?.state !== "running") {
      // Can't hear the microphone, so never hold it shut.
      level = MIN_LEVEL;
      if (closedByUs && !mic.isMuted) track.enabled = true;
      closedByUs = false;
      return;
    }

    analyser!.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    const rms = Math.sqrt(sum / samples.length);
    level = Math.max(MIN_LEVEL, rms > 0 ? 20 * Math.log10(rms) : MIN_LEVEL);

    const threshold = inputSensitivitySetting.getValue();
    if (mic.isMuted) {
      // Muting is the user's: leave it alone, and don't reopen on unmute's behalf.
      closedByUs = false;
      return;
    }
    if (threshold === null) {
      if (closedByUs) track.enabled = true;
      closedByUs = false;
      return;
    }
    const now = performance.now();
    if (level >= threshold) lastLoud = now;
    const open = now - lastLoud < HOLD_MS;
    if (open && closedByUs) {
      track.enabled = true;
      closedByUs = false;
    } else if (!open && track.enabled) {
      track.enabled = false;
      closedByUs = true;
    }
  };

  const timer = setInterval(tick, TICK_MS);
  return (): void => {
    clearInterval(timer);
    const mic = getLiveMicrophone();
    if (closedByUs && mic && !mic.isMuted) mic.mediaStreamTrack.enabled = true;
    release();
    level = MIN_LEVEL;
  };
}
