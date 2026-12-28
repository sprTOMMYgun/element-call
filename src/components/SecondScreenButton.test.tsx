/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { expect, test, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BehaviorSubject } from "rxjs";

import { SecondScreenButton, ShowOwnStreamButton } from "./SecondScreenButton";
import { hideOwnStreamSetting } from "../settings/settings";

test("offers a second screen only while sharing, then stops it", async () => {
  const screenCount$ = new BehaviorSubject(0);
  const toggleSecondScreen = vi.fn();
  render(<SecondScreenButton vm={{ screenCount$, toggleSecondScreen }} />);
  expect(screen.queryByRole("button")).toBe(null);

  act(() => screenCount$.next(1));
  await userEvent.click(screen.getByRole("button", { name: "Add screen" }));
  expect(toggleSecondScreen).toHaveBeenCalledTimes(1);

  act(() => screenCount$.next(2));
  screen.getByRole("button", { name: "Stop 2nd screen" });
});

test("is not there where a second screen can't be shared", () => {
  render(
    <SecondScreenButton
      vm={{
        screenCount$: new BehaviorSubject(1),
        toggleSecondScreen: null,
      }}
    />,
  );
  expect(screen.queryByRole("button")).toBe(null);
});

test("brings your own hidden stream back", async () => {
  const screenCount$ = new BehaviorSubject(0);
  hideOwnStreamSetting.setValue(true);
  render(<ShowOwnStreamButton vm={{ screenCount$ }} />);
  // Nothing to bring back while you aren't sharing
  expect(screen.queryByRole("button")).toBe(null);

  act(() => screenCount$.next(1));
  await userEvent.click(screen.getByRole("button", { name: "Show my stream" }));
  expect(hideOwnStreamSetting.getValue()).toBe(false);
  expect(screen.queryByRole("button")).toBe(null);
});
