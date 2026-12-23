/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@vector-im/compound-web";
import { type MatrixClient } from "matrix-js-sdk";

import { SoundboardButton } from "./Soundboard";

vi.mock("../audio/inputSensitivity", () => ({ primeInputMeter: vi.fn() }));

const client = {
  getOpenIdToken: async () =>
    Promise.resolve({
      access_token: "token",
      expires_in: 3600,
      matrix_server_name: "example.org",
      token_type: "Bearer",
    }),
} as unknown as MatrixClient;

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            ["Peter the Horse", "Horse neigh", "Airhorn"].map((name, i) => ({
              id: String(i),
              name,
              canDelete: false,
            })),
          ),
        ),
      ),
    ),
  );
});

afterEach(() => vi.unstubAllGlobals());

const shown = (): string[] =>
  screen
    .queryAllByRole("menuitem", { name: /^▶/ })
    .map((item) => item.textContent ?? "");

it("filters the sounds while typing, and keeps the focus", async () => {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <SoundboardButton client={client} />
    </TooltipProvider>,
  );
  await user.click(screen.getByTestId("soundboard_button"));
  const search = await screen.findByRole("searchbox");
  expect(shown()).toHaveLength(3);

  await user.click(search);
  await user.keyboard("HORSE");
  expect(shown()).toEqual(["▶ Peter the Horse", "▶ Horse neigh"]);

  // Moving the mouse over and off a sound must not interrupt the typing
  await user.hover(screen.getByRole("menuitem", { name: /neigh/ }));
  await user.hover(search);
  expect(search).toHaveFocus();
  await user.keyboard(" pet");
  expect(shown()).toEqual(["▶ Peter the Horse"]);

  await user.keyboard("zzz");
  expect(shown()).toEqual([]);
  screen.getByText("No sounds match your search.");
  screen.getByRole("menuitem", { name: /Stop all sounds/ });

  await user.clear(search);
  expect(shown()).toHaveLength(3);
});
