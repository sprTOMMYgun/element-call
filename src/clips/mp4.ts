/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

/** One compressed picture or piece of sound; `time` is in seconds. */
export interface Sample {
  data: Uint8Array<ArrayBuffer>;
  time: number;
  key: boolean;
}

export interface VideoInfo {
  width: number;
  height: number;
  /** The H.264 decoder settings (avcC). */
  description: Uint8Array;
}

export interface AudioInfo {
  codec: "aac" | "opus";
  sampleRate: number;
  channels: number;
  /** Samples of sound in each piece. */
  frameSize: number;
  /** AAC only: the decoder settings (AudioSpecificConfig). */
  description?: Uint8Array;
}

type Bytes = Uint8Array<ArrayBuffer>;
const VIDEO_TIMESCALE = 90_000;

function concat(parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const text = (s: string): Bytes => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u8 = (...values: number[]): Bytes => Uint8Array.from(values);
const u16 = (...values: number[]): Bytes =>
  Uint8Array.from(values.flatMap((v) => [(v >>> 8) & 255, v & 255]));
function u32(values: number[]): Bytes {
  const view = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((v, i) => view.setUint32(i * 4, v));
  return new Uint8Array(view.buffer);
}

const box = (type: string, ...parts: Uint8Array[]): Bytes => {
  const size = parts.reduce((n, p) => n + p.length, 8);
  return concat([u32([size]), text(type), ...parts]);
};
/** A box that starts with a version (0) and flags. */
const fullBox = (type: string, flags: number, ...parts: Uint8Array[]): Bytes =>
  box(type, u32([flags]), ...parts);

const MATRIX = u32([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]);

/** Consecutive equal values as [count, value] pairs. */
export function runs(values: number[]): number[] {
  const out: number[] = [];
  for (const value of values) {
    if (out.length > 0 && out[out.length - 1] === value) out[out.length - 2]++;
    else out.push(1, value);
  }
  return out;
}

/** MPEG-4 descriptor with a one-byte length (all of ours are short). */
const descriptor = (tag: number, ...parts: Uint8Array[]): Bytes => {
  const body = concat(parts);
  return concat([u8(tag, body.length), body]);
};

function videoEntry(info: VideoInfo): Bytes {
  return box(
    "avc1",
    u8(0, 0, 0, 0, 0, 0),
    u16(1),
    u32([0, 0, 0, 0]),
    u16(info.width, info.height),
    u32([0x480000, 0x480000, 0]),
    u16(1),
    new Uint8Array(32),
    u16(24, 0xffff),
    box("avcC", info.description),
  );
}

function audioEntry(info: AudioInfo): Bytes {
  const { sampleRate, channels } = info;
  const settings =
    info.codec === "opus"
      ? box(
          "dOps",
          u8(0, channels),
          u16(312), // Samples to skip at the start
          u32([sampleRate]),
          u16(0),
          u8(0),
        )
      : fullBox(
          "esds",
          0,
          descriptor(
            3,
            u16(0),
            u8(0),
            descriptor(
              4,
              u8(0x40, 0x15, 0, 0, 0),
              u32([0, 0]),
              descriptor(5, info.description ?? new Uint8Array()),
            ),
            descriptor(6, u8(2)),
          ),
        );
  return box(
    info.codec === "opus" ? "Opus" : "mp4a",
    u8(0, 0, 0, 0, 0, 0),
    u16(1),
    u32([0, 0]),
    u16(channels, 16, 0, 0),
    u32([sampleRate * 65536]),
    settings,
  );
}

interface Track {
  samples: Sample[];
  /** Per sample, in the track's timescale. */
  durations: number[];
  timescale: number;
  handler: "vide" | "soun";
  size: [number, number];
  entry: Bytes;
}

/** The pieces of a track are stored in half-second groups, to play smoothly. */
interface Group {
  track: number;
  samples: Sample[];
  time: number;
  offset: number;
}

function groupsOf(track: Track, index: number, start: number): Group[] {
  const groups: Group[] = [];
  let slot = -1;
  for (const sample of track.samples) {
    const now = Math.floor((sample.time - start) * 2);
    if (groups.length === 0 || now !== slot)
      groups.push({ track: index, samples: [], time: sample.time, offset: 0 });
    slot = now;
    groups[groups.length - 1].samples.push(sample);
  }
  return groups;
}

function trackBox(track: Track, id: number, groups: Group[]): Bytes {
  const total = track.durations.reduce((a, b) => a + b, 0);
  const milliseconds = Math.round((total / track.timescale) * 1000);
  const sound = track.handler === "soun";
  const keys = track.samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const stts = runs(track.durations);
  // [first group, samples per group, entry], whenever the group size changes
  const stsc: number[] = [];
  groups.forEach((g, i) => {
    if (i === 0 || groups[i - 1].samples.length !== g.samples.length)
      stsc.push(i + 1, g.samples.length, 1);
  });
  return box(
    "trak",
    fullBox(
      "tkhd",
      3,
      u32([0, 0, id, 0, milliseconds, 0, 0]),
      u16(0, 0, sound ? 0x100 : 0, 0),
      MATRIX,
      u32(track.size.map((v) => v * 65536)),
    ),
    box(
      "mdia",
      fullBox(
        "mdhd",
        0,
        u32([0, 0, track.timescale, total]),
        u16(0x55c4, 0), // No particular language
      ),
      fullBox(
        "hdlr",
        0,
        u32([0]),
        text(track.handler),
        u32([0, 0, 0]),
        text("Clip\0"),
      ),
      box(
        "minf",
        sound
          ? fullBox("smhd", 0, u32([0]))
          : fullBox("vmhd", 1, u16(0, 0, 0, 0)),
        box("dinf", fullBox("dref", 0, u32([1]), fullBox("url ", 1))),
        box(
          "stbl",
          fullBox("stsd", 0, u32([1]), track.entry),
          fullBox("stts", 0, u32([stts.length / 2, ...stts])),
          ...(sound ? [] : [fullBox("stss", 0, u32([keys.length, ...keys]))]),
          fullBox("stsc", 0, u32([stsc.length / 3, ...stsc])),
          fullBox(
            "stsz",
            0,
            u32([
              0,
              track.samples.length,
              ...track.samples.map((s) => s.data.length),
            ]),
          ),
          fullBox("stco", 0, u32([groups.length, ...groups.map((g) => g.offset)])),
        ),
      ),
    ),
  );
}

/**
 * Writes an MP4 file. The first picture must be a key frame, and both tracks
 * must start at (about) the same time. `end` is when the last picture ends.
 */
export function writeMp4(
  video: { info: VideoInfo; samples: Sample[] },
  audio: { info: AudioInfo; samples: Sample[] } | undefined,
  end: number,
): Blob {
  const start = video.samples[0].time;
  // From rounded positions, so that rounding never adds up
  const ticks = [...video.samples.map((s) => s.time), end].map((t) =>
    Math.round((t - start) * VIDEO_TIMESCALE),
  );
  const tracks: Track[] = [
    {
      samples: video.samples,
      durations: video.samples.map((_, i) =>
        Math.max(1, ticks[i + 1] - ticks[i]),
      ),
      timescale: VIDEO_TIMESCALE,
      handler: "vide",
      size: [video.info.width, video.info.height],
      entry: videoEntry(video.info),
    },
  ];
  if (audio !== undefined && audio.samples.length > 0)
    tracks.push({
      samples: audio.samples,
      durations: audio.samples.map(() => audio.info.frameSize),
      timescale: audio.info.sampleRate,
      handler: "soun",
      size: [0, 0],
      entry: audioEntry(audio.info),
    });

  const perTrack = tracks.map((track, i) => groupsOf(track, i, start));
  const ordered = perTrack
    .flat()
    .sort((a, b) => a.time - b.time || a.track - b.track);

  const header = (): Bytes => {
    const milliseconds = Math.round((end - start) * 1000);
    return concat([
      box("ftyp", text("isom"), u32([0x200]), text("isomiso2avc1mp41")),
      box(
        "moov",
        fullBox(
          "mvhd",
          0,
          u32([0, 0, 1000, milliseconds, 0x10000]),
          u16(0x100, 0),
          u32([0, 0]),
          MATRIX,
          u32([0, 0, 0, 0, 0, 0, tracks.length + 1]),
        ),
        ...tracks.map((track, i) => trackBox(track, i + 1, perTrack[i])),
      ),
    ]);
  };
  // The header's size doesn't depend on the offsets, so: measure, then fill in
  let offset = header().length + 8;
  const mdatStart = offset;
  for (const group of ordered) {
    group.offset = offset;
    for (const sample of group.samples) offset += sample.data.length;
  }
  return new Blob(
    [
      header(),
      u32([offset - mdatStart + 8]),
      text("mdat"),
      ...ordered.flatMap((g) => g.samples.map((s) => s.data)),
    ],
    { type: "video/mp4" },
  );
}
