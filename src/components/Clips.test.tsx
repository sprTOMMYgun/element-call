/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ClipSource, sendClipNotice } from "@element-hq/matrixrtc-sdk";

import { ClipButton, pickStream } from "./Clips";
import { clipsEnabledSetting } from "../settings/settings";

const mocks = vi.hoisted(() => ({
  streams: [] as unknown[],
  save: vi.fn(),
  stop: vi.fn(),
  started: vi.fn(),
  notice: undefined as undefined | ((identity: string, on: boolean) => void),
}));

vi.mock("@element-hq/matrixrtc-sdk", async (original) => ({
  ...(await original<object>()),
  sendClipNotice: vi.fn(async () => Promise.resolve()),
  onClipNotice: (l: (identity: string, on: boolean) => void): (() => void) => {
    mocks.notice = l;
    return () => {};
  },
}));
vi.mock("../clips/clipRecorder", () => ({
  clipsSupported: (): boolean => true,
  clipStreams: (): unknown[] => mocks.streams,
  ClipRecorder: class {
    public constructor(stream: unknown) {
      mocks.started(stream);
    }
    public save = mocks.save;
    public stop = mocks.stop;
  },
}));

const stream = (id: string, isLocal = false): ClipSource =>
  ({ id, isLocal, identity: "x", source: "screenShare" }) as ClipSource;

beforeEach(() => {
  mocks.streams = [];
  clipsEnabledSetting.setValue(true);
  URL.createObjectURL = vi.fn(() => "blob:clip");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.clearAllMocks());

it("shows nothing without a stream", () => {
  render(<ClipButton />);
  expect(screen.queryByTestId("clip_button")).toBeNull();
  expect(screen.queryByTestId("clip_notice")).toBeNull();
  expect(mocks.started).not.toHaveBeenCalled();
});

it("is on by default during a stream, tells the others, and saves", async () => {
  mocks.streams = [stream("a")];
  mocks.save.mockResolvedValue({ file: new Blob(["x"]), seconds: 60.4 });
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  render(<ClipButton />);
  await userEvent.click(await screen.findByTestId("clip_button"));
  expect(screen.getByTestId("clip_notice")).toBeInTheDocument();
  expect(sendClipNotice).toHaveBeenCalledWith(true);
  await screen.findByText("Saved the last 60 seconds to your downloads");
  expect(click).toHaveBeenCalledOnce();
});

it("stops recording when switched off", async () => {
  mocks.streams = [stream("a")];
  render(<ClipButton />);
  await screen.findByTestId("clip_button");
  act(() => clipsEnabledSetting.setValue(false));
  await waitFor(() => expect(screen.queryByTestId("clip_button")).toBeNull());
  expect(mocks.stop).toHaveBeenCalled();
  expect(sendClipNotice).toHaveBeenLastCalledWith(false);
});

it("shows the notice when somebody else keeps clips", () => {
  clipsEnabledSetting.setValue(false);
  render(<ClipButton />);
  act(() => mocks.notice!("friend", true));
  expect(screen.getByTestId("clip_notice")).toBeInTheDocument();
  act(() => mocks.notice!("friend", false));
  expect(screen.queryByTestId("clip_notice")).toBeNull();
});

it("records the chosen stream while it lasts, else the first", () => {
  const [a, b] = [stream("a", true), stream("b")];
  expect(pickStream([a, b], null)).toBe(a);
  expect(pickStream([a, b], "b")).toBe(b);
  expect(pickStream([a], "b")).toBe(a);
  expect(pickStream([], "b")).toBeUndefined();
});
