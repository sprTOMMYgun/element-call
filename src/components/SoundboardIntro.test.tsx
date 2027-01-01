/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { TooltipProvider } from "@vector-im/compound-web";
import { type MatrixClient } from "matrix-js-sdk";

const mic = vi.hoisted(() => ({
  now: undefined as { isMuted: boolean } | undefined,
  play: vi.fn(),
}));
vi.mock("@element-hq/matrixrtc-sdk", async (original) => ({
  ...(await original<object>()),
  getLiveMicrophone: (): unknown => mic.now,
  playIntoMicrophone: mic.play,
}));
vi.mock("../audio/inputSensitivity", () => ({ primeInputMeter: vi.fn() }));

const client = {
  getOpenIdToken: async () =>
    Promise.resolve({ access_token: "token", expires_in: 3600 }),
} as unknown as MatrixClient;

let intro: object | null;
let audio: string;
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules(); // the intro plays once for each time the page is opened
  intro = { id: "airhorn1", name: "Airhorn" };
  audio = "running";
  mic.now = undefined;
  mic.play.mockReset().mockResolvedValue({ ended: Promise.resolve() });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Promise.resolve(
        new Response(
          url.endsWith("/intro") ? JSON.stringify({ sound: intro }) : "audio",
        ),
      ),
    ),
  );
  vi.stubGlobal(
    "AudioContext",
    class {
      public state = audio;
      public resume = async (): Promise<void> => Promise.resolve();
      public close = async (): Promise<void> => Promise.resolve();
    },
  );
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      public decodeAudioData = async (): Promise<unknown> =>
        Promise.resolve({ duration: 1 });
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function join(): Promise<() => void> {
  const { SoundboardButton } = await import("./Soundboard");
  const ui = (
    <TooltipProvider>
      <SoundboardButton client={client} />
    </TooltipProvider>
  );
  return render(ui).unmount;
}
const wait = async (ms: number): Promise<unknown> =>
  vi.advanceTimersByTimeAsync(ms);

it("plays once the microphone has been sent for a moment, and only once", async () => {
  const leave = await join();
  await wait(5000);
  expect(mic.play).not.toHaveBeenCalled();
  mic.now = { isMuted: false };
  await wait(1500);
  expect(mic.play).not.toHaveBeenCalled();
  await wait(1500);
  expect(mic.play).toHaveBeenCalledTimes(1);
  leave();
  await join(); // the call's screen was put back, e.g. after reconnecting
  await wait(40000);
  expect(mic.play).toHaveBeenCalledTimes(1);
});

it("waits for a muted microphone, but not for ever", async () => {
  mic.now = { isMuted: true };
  await join();
  await wait(10000);
  expect(mic.play).not.toHaveBeenCalled();
  mic.now = { isMuted: false };
  await wait(3000);
  expect(mic.play).toHaveBeenCalledTimes(1);
});

it.each(["unmuted too late", "left", "no intro", "audio blocked"])(
  "doesn't play: %s",
  async (why) => {
    if (why === "no intro") intro = null;
    if (why === "audio blocked") audio = "suspended";
    if (why !== "unmuted too late") mic.now = { isMuted: false };
    const leave = await join();
    await wait(1000);
    if (why === "left") leave();
    await wait(31000);
    mic.now = { isMuted: false };
    await wait(10000);
    expect(mic.play).not.toHaveBeenCalled();
  },
);
