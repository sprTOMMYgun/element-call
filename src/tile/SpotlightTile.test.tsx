/*
Copyright 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type JSX } from "react";
import { test, expect, vi } from "vitest";
import { act, isInaccessible, render, screen } from "@testing-library/react";
import { axe } from "vitest-axe";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@vector-im/compound-web";
import { BehaviorSubject } from "rxjs";
import { RTC_CALL_INTENT_AUDIO } from "matrix-js-sdk/lib/matrixrtc";

import { SpotlightTile } from "./SpotlightTile";
import { STREAM_GAP, streamGrid } from "./streamGrid";
import {
  mockMediaDevices,
  mockRtcMembership,
  mockLocalMedia,
  mockRemoteMedia,
  mockRemoteScreenShare,
} from "../utils/test";
import { SpotlightTileViewModel } from "../state/TileViewModel";
import { constant } from "../state/Behavior";
import {
  createRingingMedia,
  type RingingMediaViewModel,
} from "../state/media/RingingMediaViewModel";

global.IntersectionObserver = class MockIntersectionObserver {
  public observe(): void {}
  public unobserve(): void {}
  public disconnect(): void {}
} as unknown as typeof IntersectionObserver;

test("SpotlightTile is accessible", async () => {
  const vm1 = mockRemoteMedia(
    mockRtcMembership("@alice:example.org", "AAAA"),
    {
      rawDisplayName: "Alice",
      getMxcAvatarUrl: () => "mxc://adfsg",
    },
    [],
  );

  const vm2 = mockLocalMedia(
    mockRtcMembership("@bob:example.org", "BBBB"),
    {
      rawDisplayName: "Bob",
      getMxcAvatarUrl: () => "mxc://dlskf",
    },
    [],
    mockMediaDevices({}),
  );

  const user = userEvent.setup();
  const toggleExpanded = vi.fn();
  const { container } = render(
    <SpotlightTile
      vm={
        new SpotlightTileViewModel(
          constant([vm1, vm2]),
          constant(false),
          constant("solid"),
        )
      }
      targetWidth={300}
      targetHeight={200}
      expanded={false}
      onToggleExpanded={toggleExpanded}
      showIndicators
      showNameTags
      showRingingStatus
      focusable={true}
    />,
  );

  expect(await axe(container)).toHaveNoViolations();
  // Alice should be in the spotlight, with her name and avatar on the
  // first page
  screen.getByText("Alice");
  const aliceAvatar = screen.getByRole("img");
  expect(screen.queryByRole("button", { name: "common.back" })).toBe(null);
  // Bob should be out of the spotlight, and therefore invisible
  expect(isInaccessible(screen.getByText("Bob"))).toBe(true);
  // Now navigate to Bob
  await user.click(screen.getByRole("button", { name: "Next" }));
  screen.getByText("Bob");
  expect(screen.getByRole("img")).not.toBe(aliceAvatar);
  expect(isInaccessible(screen.getByText("Alice"))).toBe(true);
  // Can toggle whether the tile is expanded
  await user.click(screen.getByRole("button", { name: "Expand" }));
  expect(toggleExpanded).toHaveBeenCalled();
});

test("Screen share volume UI is shown when screen share has audio", async () => {
  const vm = mockRemoteScreenShare(
    mockRtcMembership("@alice:example.org", "AAAA"),
    {},
    [],
  );

  vi.spyOn(vm, "audioEnabled$", "get").mockReturnValue(constant(true));

  const toggleExpanded = vi.fn();
  const { container } = render(
    <TooltipProvider>
      <SpotlightTile
        vm={
          new SpotlightTileViewModel(
            constant([vm]),
            constant(false),
            constant("solid"),
          )
        }
        targetWidth={300}
        targetHeight={200}
        expanded={false}
        onToggleExpanded={toggleExpanded}
        showIndicators
        showNameTags
        showRingingStatus
        focusable
      />
    </TooltipProvider>,
  );

  expect(await axe(container)).toHaveNoViolations();

  // Volume menu button should exist
  expect(screen.queryByRole("button", { name: /volume/i })).toBeInTheDocument();
});

test("Screen share volume UI is hidden when screen share has no audio", async () => {
  const vm = mockRemoteScreenShare(
    mockRtcMembership("@alice:example.org", "AAAA"),
    {},
    [],
  );

  vi.spyOn(vm, "audioEnabled$", "get").mockReturnValue(constant(false));

  const toggleExpanded = vi.fn();
  const { container } = render(
    <SpotlightTile
      vm={
        new SpotlightTileViewModel(
          constant([vm]),
          constant(false),
          constant("solid"),
        )
      }
      targetWidth={300}
      targetHeight={200}
      expanded={false}
      onToggleExpanded={toggleExpanded}
      showIndicators
      showNameTags
      showRingingStatus
      focusable
    />,
  );

  expect(await axe(container)).toHaveNoViolations();

  // Volume menu button should not exist
  expect(
    screen.queryByRole("button", { name: /volume/i }),
  ).not.toBeInTheDocument();
});

test("SpotlightTile displays ringing media", async () => {
  const pickupState$ = new BehaviorSubject<
    RingingMediaViewModel["pickupState$"]["value"]
  >("ringing");
  const vm = createRingingMedia({
    pickupState$,
    id: "test",
    intent: RTC_CALL_INTENT_AUDIO,
    userId: "@alice:example.org",
    displayName$: constant("Alice"),
    mxcAvatarUrl$: constant(undefined),
  });

  const toggleExpanded = vi.fn();
  const { container } = render(
    <SpotlightTile
      vm={
        new SpotlightTileViewModel(
          constant([vm]),
          constant(false),
          constant("solid"),
        )
      }
      targetWidth={300}
      targetHeight={200}
      expanded={false}
      onToggleExpanded={toggleExpanded}
      showIndicators
      showNameTags
      showRingingStatus
      focusable={true}
    />,
  );

  expect(await axe(container)).toHaveNoViolations();
  // Alice should be in the spotlight with the right status
  screen.getByText("Alice");
  screen.getByText("Calling…");

  // Now we time out ringing to Alice
  act(() => pickupState$.next("timeout"));
  screen.getByText("Call ended");
});

test("several streams show together, or one at a time", async () => {
  const share = (id: string, name: string): typeof vm1 => {
    const vm = mockRemoteScreenShare(
      mockRtcMembership(`@${id}:example.org`, id),
      { rawDisplayName: name },
      [],
    );
    vi.spyOn(vm, "audioEnabled$", "get").mockReturnValue(constant(true));
    return Object.create(vm, { id: { value: id } });
  };
  const vm1 = mockRemoteScreenShare(
    mockRtcMembership("@x:example.org", "X"),
    {},
    [],
  );
  const alice = share("alice", "Alice");
  const bob = share("bob", "Bob");
  const media$ = new BehaviorSubject([alice, bob]);
  const user = userEvent.setup();
  const tile = (targetWidth: number): JSX.Element => (
    <TooltipProvider>
      <SpotlightTile
        vm={
          new SpotlightTileViewModel(
            media$ as never,
            constant(false),
            constant("solid"),
          )
        }
        targetWidth={targetWidth}
        targetHeight={600}
        expanded={false}
        onToggleExpanded={vi.fn()}
        showIndicators
        showNameTags
        showRingingStatus
        focusable
      />
    </TooltipProvider>
  );
  const { container, unmount } = render(tile(1000));
  expect(await axe(container)).toHaveNoViolations();
  const hidden = (name: string): boolean =>
    isInaccessible(screen.getByText(name));

  // Both show, each with its own volume, and there's nothing to page through
  expect([hidden("Alice"), hidden("Bob")]).toEqual([false, false]);
  expect(screen.getAllByRole("button", { name: /volume/i }).length).toBe(2);
  expect(screen.queryByRole("button", { name: "Next" })).toBe(null);

  // Only Bob, without his video being replaced
  const bobTile = container.querySelector('[data-id="bob"]');
  await user.click(
    screen.getAllByRole("button", { name: "Show only this stream" })[1],
  );
  expect([hidden("Alice"), hidden("Bob")]).toEqual([true, false]);
  expect(container.querySelector('[data-id="bob"]')).toBe(bobTile);
  expect(screen.getAllByRole("button", { name: /volume/i }).length).toBe(1);
  screen.getByRole("button", { name: "Back" });

  // And all of them again
  await user.click(screen.getByRole("button", { name: "Show all streams" }));
  expect([hidden("Alice"), hidden("Bob")]).toEqual([false, false]);

  // When one ends, the other is an ordinary single stream
  act(() => media$.next([alice]));
  expect(screen.queryByRole("button", { name: /stream(s)?$/ })).toBe(null);
  unmount();

  // Too small for several
  media$.next([alice, bob]);
  render(tile(300));
  expect([hidden("Alice"), hidden("Bob")]).toEqual([false, true]);
  expect(screen.queryByRole("button", { name: "Show all streams" })).toBe(null);
});

test("streams get as large as they fit", () => {
  // Side by side when wide, above each other when tall
  expect(streamGrid(2, 1600, 500)).toEqual({ width: 796, height: 447 });
  expect(streamGrid(2, 800, 908)).toEqual({ width: 800, height: 450 });
  expect(streamGrid(4, 1608, 908)).toEqual({ width: 800, height: 450 });
  for (let n = 1; n <= 9; n++)
    for (const [w, h] of [
      [1700, 900],
      [900, 1700],
      [500, 300],
    ]) {
      const { width, height } = streamGrid(n, w, h);
      const columns = Math.floor((w + STREAM_GAP) / (width + STREAM_GAP));
      const rows = Math.floor((h + STREAM_GAP) / (height + STREAM_GAP));
      expect(columns * rows).toBeGreaterThanOrEqual(n);
    }
});
