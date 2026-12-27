/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { type Sample } from "./mp4";

/** How much is kept, in seconds. */
export const CLIP_SECONDS = 60;
/** Never hold more video than this, whatever the encoder produces. */
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

/** The last minute of compressed video and sound. */
export class ClipBuffer {
  private video: Sample[] = [];
  private audio: Sample[] = [];
  private bytes = 0;

  public constructor(
    private readonly seconds = CLIP_SECONDS,
    private readonly maxBytes = MAX_VIDEO_BYTES,
  ) {}

  public addVideo(sample: Sample): void {
    // Nothing can be shown before the first key frame
    if (this.video.length === 0 && !sample.key) return;
    this.video.push(sample);
    this.bytes += sample.data.length;
    if (sample.key) this.trim(sample.time);
  }

  public addAudio(sample: Sample): void {
    this.audio.push(sample);
  }

  public clearVideo(): void {
    this.video = [];
    this.bytes = 0;
  }

  public clearAudio(): void {
    this.audio = [];
  }

  /** Drops what is no longer needed, whole key frame sections at a time. */
  private trim(now: number): void {
    let from = 0;
    let bytes = this.bytes;
    let sectionBytes = 0;
    for (let i = 0; i < this.video.length; i++) {
      const { key, time, data } = this.video[i];
      if (i > 0 && key) {
        // Is what comes before this key frame still wanted?
        if (time > now - this.seconds && bytes <= this.maxBytes) break;
        from = i;
        bytes -= sectionBytes;
        sectionBytes = 0;
      }
      sectionBytes += data.length;
    }
    this.video.splice(0, from);
    this.bytes = bytes;
    const start = this.video[0].time;
    const firstWanted = this.audio.findIndex((s) => s.time >= start);
    this.audio.splice(0, firstWanted === -1 ? this.audio.length : firstWanted);
  }

  /** The last minute (up to one key frame section more), or null if empty. */
  public take(now: number): { video: Sample[]; audio: Sample[] } | null {
    let from = 0;
    this.video.forEach((s, i) => {
      if (s.key && s.time <= now - this.seconds) from = i;
    });
    const video = this.video.slice(from);
    if (video.length === 0) return null;
    return {
      video,
      audio: this.audio.filter((s) => s.time >= video[0].time && s.time < now),
    };
  }
}

/**
 * Puts a media source's own timestamps on our clock. Its spacing is kept (it's
 * steadier than when things happen to arrive), but it can't drift away.
 */
export class SourceClock {
  private offset: number | undefined;
  private last = -Infinity;

  public toOurs(source: number, arrival: number): number {
    const error = arrival - source - (this.offset ?? Infinity);
    if (Math.abs(error) > 0.1) this.offset = arrival - source;
    else this.offset! += error * 0.02;
    // Always forwards
    this.last = Math.max(source + this.offset!, this.last + 0.001);
    return this.last;
  }

  /** A time of our own (a repeated picture). */
  public own(now: number): number {
    this.last = Math.max(now, this.last + 0.001);
    return this.last;
  }
}

/**
 * Keeps sound in step with the clock. Sound has no timestamps in the file:
 * each piece simply follows the last. So a gap has to be filled with silence.
 */
export class SoundClock {
  private samples = 0;
  private lowest = Infinity;
  private seen = 0;
  /** Pieces still to leave out, when the sound has got ahead. */
  private skip = 0;

  public constructor(
    private start: number,
    private readonly rate: number,
  ) {}

  /** The time of the given sample. */
  public timeOf(sample: number): number {
    return this.start + sample / this.rate;
  }

  /**
   * Called for each piece that arrives. Returns how many samples of silence to
   * put before it, or null to leave the piece out.
   */
  public add(count: number, arrival: number): number | null {
    if (this.skip > 0) {
      this.skip--;
      return null;
    }
    const lag = arrival - this.timeOf(this.samples + count);
    this.lowest = Math.min(this.lowest, lag);
    let silence = 0;
    if (++this.seen >= 50 || this.samples === 0 || lag > 1) {
      // Late pieces are normal; late for half a second means a real gap
      const behind = this.seen >= 50 && lag <= 1 ? this.lowest : lag;
      this.seen = 0;
      this.lowest = Infinity;
      if (behind < -0.08) this.skip = Math.round((-behind * this.rate) / count);
      if (behind > 0.08) {
        // More than a minute of silence is never needed
        const fill = Math.min(behind, CLIP_SECONDS + 5);
        this.start += behind - fill;
        silence = Math.round(fill * this.rate);
      }
    }
    this.samples += silence + count;
    return silence;
  }
}

/** The size to record at: at most 1080p, never enlarged, even numbers. */
export function clipSize(width: number, height: number): [number, number] {
  const [w, h] = height > width ? [1080, 1920] : [1920, 1080];
  const scale = Math.min(1, w / width, h / height);
  const even = (v: number): number => Math.max(2, Math.floor((v * scale) / 2 + 1e-6) * 2);
  return [even(width), even(height)];
}
