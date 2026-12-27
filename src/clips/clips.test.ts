/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { ClipBuffer, clipSize, SoundClock, SourceClock } from "./clipBuffer";
import { runs, type Sample, writeMp4 } from "./mp4";

const sample = (time: number, key = true, size = 10): Sample => ({
  data: new Uint8Array(size),
  time,
  key,
});

/** Records `length` seconds: 10 pictures a second, a key frame every 2 s. */
function record(length: number, buffer = new ClipBuffer(), size = 10): ClipBuffer {
  for (let i = 0; i < length * 10; i++) {
    buffer.addAudio(sample(i / 10));
    buffer.addVideo(sample(i / 10, i % 20 === 0, size));
  }
  return buffer;
}

describe("ClipBuffer", () => {
  it("gives everything while there is less than a minute", () => {
    const clip = record(20).take(20)!;
    expect(clip.video).toHaveLength(200);
    expect(clip.video[0].time).toBe(0);
  });

  it("gives the last minute, starting at a key frame", () => {
    const { video, audio } = record(300).take(300)!;
    expect(video[0].key).toBe(true);
    expect(300 - video[0].time).toBeGreaterThanOrEqual(60);
    expect(300 - video[0].time).toBeLessThanOrEqual(62);
    expect(audio[0].time).toBe(video[0].time);
  });

  it("forgets what is older", () => {
    const buffer = record(300);
    // Asking for an earlier minute shows what is still held
    expect(buffer.take(200)!.video[0].time).toBeGreaterThanOrEqual(236);
  });

  it("holds less time rather than too much data", () => {
    const { video } = record(100, new ClipBuffer(60, 10_000), 100).take(100)!;
    expect(video.length * 100).toBeLessThanOrEqual(12_000);
    expect(video[0].key).toBe(true);
  });

  it("waits for a key frame, and is empty before one", () => {
    const buffer = new ClipBuffer();
    buffer.addVideo(sample(0, false));
    expect(buffer.take(1)).toBeNull();
  });
});

describe("clocks", () => {
  it("keeps a source's own spacing but follows jumps", () => {
    const clock = new SourceClock();
    expect(clock.toOurs(1000, 5)).toBeCloseTo(5);
    expect(clock.toOurs(1000.033, 5.05)).toBeCloseTo(5.033, 2);
    expect(clock.toOurs(1010, 60)).toBeCloseTo(60);
    // Never backwards
    expect(clock.toOurs(1010, 50)).toBeGreaterThan(60);
  });

  it("fills a gap in the sound with silence", () => {
    const clock = new SoundClock(0, 48_000);
    expect(clock.add(480, 0.01)).toBe(0);
    for (let i = 2; i <= 100; i++) expect(clock.add(480, i / 100)).toBe(0);
    // Nothing for 5 seconds
    expect(clock.add(480, 6.01)! / 48_000).toBeCloseTo(5, 1);
    expect(clock.timeOf(0)).toBe(0);
  });

  it("never adds more than about a minute of silence", () => {
    const clock = new SoundClock(0, 48_000);
    clock.add(480, 0.01);
    expect(clock.add(480, 3600)! / 48_000).toBeCloseTo(65, 1);
  });

  it("catches up again after too much silence", () => {
    const clock = new SoundClock(0, 48_000);
    for (let i = 1; i <= 100; i++) clock.add(480, i / 100);
    // One piece arrives 2 s late, and everything after it on time
    clock.add(480, 3.01);
    let samples = 0;
    for (let i = 102; i <= 1000; i++) {
      const silence = clock.add(480, i / 100);
      if (silence !== null) samples += silence + 480;
    }
    const at = clock.timeOf(101 * 480 + 2 * 48_000 + samples);
    expect(Math.abs(at - 10)).toBeLessThan(0.1);
  });

  it("puts up with uneven arrival", () => {
    const clock = new SoundClock(0, 48_000);
    let silence = 0;
    for (let i = 1; i <= 1000; i++)
      silence += clock.add(480, i / 100 + (i % 7 === 0 ? 0.15 : 0)) ?? 0;
    expect(silence).toBe(0);
  });
});

it("records at 1080p at most, without stretching", () => {
  expect(clipSize(3840, 2160)).toEqual([1920, 1080]);
  expect(clipSize(1280, 720)).toEqual([1280, 720]);
  expect(clipSize(3440, 1440)).toEqual([1920, 802]);
  expect(clipSize(1080, 2400)).toEqual([864, 1920]);
  expect(clipSize(801, 601)).toEqual([800, 600]);
});

describe("writeMp4", () => {
  it("counts runs", () => expect(runs([3, 3, 4, 3])).toEqual([2, 3, 1, 4, 1, 3]));

  it("points every group of samples at its own data", async () => {
    // Every sample is filled with its own number
    const numbered = (n: number, time: number): Sample => ({
      data: new Uint8Array(4).fill(n),
      time,
      key: n === 1,
    });
    const file = writeMp4(
      {
        info: { width: 4, height: 2, description: new Uint8Array(7) },
        samples: [1, 2, 3].map((n, i) => numbered(n, i * 0.4)),
      },
      {
        info: { codec: "aac", sampleRate: 48_000, channels: 2, frameSize: 1024 },
        samples: [11, 12, 13].map((n, i) => numbered(n, i * 0.4)),
      },
      1.2,
    );
    const bytes = new Uint8Array(
      await new Promise<ArrayBuffer>((resolve) => {
        const reader = new FileReader();
        reader.onload = (): void => resolve(reader.result as ArrayBuffer);
        reader.readAsArrayBuffer(file);
      }),
    );
    const view = new DataView(bytes.buffer);
    const found: number[][] = [];
    for (let i = 0; i < bytes.length - 4; i++)
      if (String.fromCharCode(...bytes.subarray(i, i + 4)) === "stco") {
        const count = view.getUint32(i + 8);
        found.push(
          Array.from(
            { length: count },
            (_, n) => bytes[view.getUint32(i + 12 + n * 4)],
          ),
        );
      }
    // 0 s and 0.4 s share the first half second; 0.8 s is in the next
    expect(found).toEqual([
      [1, 3],
      [11, 13],
    ]);
  });
});
