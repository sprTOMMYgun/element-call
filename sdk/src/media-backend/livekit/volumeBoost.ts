/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

/** One context for every boosted track; made the first time one is needed. */
let sharedContext: AudioContext | undefined;

interface Graph {
  track: MediaStreamTrack;
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  output: MediaStreamAudioDestinationNode;
  /** Chrome only feeds remote audio to Web Audio while an element plays it. */
  keepAlive: HTMLAudioElement;
}

/**
 * Plays a remote audio track louder than 100%, which a media element cannot do
 * by itself. The amplified audio is handed back to the same media elements, so
 * that muting them and choosing their output device work as they always do.
 */
export class VolumeBoost {
  private graph: Graph | undefined;
  private readonly boosted = new Set<HTMLMediaElement>();
  /** Outdates a start that is still waiting for the audio context. */
  private generation = 0;

  /** Amplify the track on these elements. A factor of 1 or less turns it off. */
  public set(
    track: MediaStreamTrack,
    elements: Iterable<HTMLMediaElement>,
    factor: number,
  ): void {
    const generation = ++this.generation;
    if (factor <= 1) {
      this.stop();
      return;
    }
    if (this.graph !== undefined && this.graph.track !== track) this.stop();

    const context = (sharedContext ??= new AudioContext());
    const targets = [...elements];
    const start = (): void => {
      // Until the context runs, the elements keep playing the plain track:
      // too quiet is better than silent
      if (generation !== this.generation || context.state !== "running") return;
      this.graph ??= createGraph(context, track);
      this.graph.gain.gain.setTargetAtTime(factor, context.currentTime, 0.02);
      for (const element of targets) {
        if (this.boosted.has(element)) continue;
        this.boosted.add(element);
        play(element, this.graph.output.stream);
      }
    };
    if (context.state === "running") start();
    else void context.resume().then(start, () => undefined);
  }

  /** Give one element its plain track back, e.g. before it is detached. */
  public release(element: HTMLMediaElement): void {
    if (this.graph === undefined || !this.boosted.delete(element)) return;
    play(element, new MediaStream([this.graph.track]));
  }

  /** Give every element its plain track back and drop the audio graph. */
  public stop(): void {
    this.generation++;
    for (const element of this.boosted) this.release(element);
    if (this.graph === undefined) return;
    this.graph.source.disconnect();
    this.graph.gain.disconnect();
    this.graph.keepAlive.srcObject = null;
    this.graph = undefined;
  }
}

function createGraph(context: AudioContext, track: MediaStreamTrack): Graph {
  const stream = new MediaStream([track]);
  const keepAlive = new Audio();
  keepAlive.muted = true;
  play(keepAlive, stream);
  const source = context.createMediaStreamSource(stream);
  const gain = context.createGain();
  const output = context.createMediaStreamDestination();
  source.connect(gain).connect(output);
  return { track, source, gain, output, keepAlive };
}

function play(element: HTMLMediaElement, stream: MediaStream): void {
  element.srcObject = stream;
  void element.play().catch(() => undefined);
}
