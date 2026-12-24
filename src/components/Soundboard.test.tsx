/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@vector-im/compound-web";
import { type MatrixClient } from "matrix-js-sdk";

import { playIntoMicrophone } from "@element-hq/matrixrtc-sdk";
import { SoundboardButton } from "./Soundboard";

vi.mock("@element-hq/matrixrtc-sdk", async (original) => ({
  ...(await original<object>()),
  playIntoMicrophone: vi.fn(),
}));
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

const drag = (
  target: Element,
  type: "dragOver" | "drop",
  files: File[],
): boolean =>
  fireEvent[type](target, { dataTransfer: { types: ["Files"], files } });

it("uploads several files dropped on the button at the same time", async () => {
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      public decodeAudioData = async (bytes: ArrayBuffer): Promise<unknown> =>
        Promise.resolve({ duration: bytes.byteLength });
    },
  );
  const list = vi.mocked(fetch).getMockImplementation()!;
  const sent: { name: string; finish: (r: Response) => void }[] = [];
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    init?.method === "POST"
      ? new Promise((finish) =>
          sent.push({
            name: (init.headers as Record<string, string>)["X-Sound-Name"],
            finish,
          }),
        )
      : list(url, init),
  );
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <SoundboardButton client={client} />
    </TooltipProvider>,
  );
  const files = [
    new File(["aa"], "one.mp3"),
    new File(["bbb"], "two.ogg"),
    new File(["too long"], "long.mp3"),
  ];
  // jsdom can't read files, nor focus the window
  for (const file of files)
    file.arrayBuffer = async (): Promise<ArrayBuffer> =>
      Promise.resolve(new ArrayBuffer(file.size));
  vi.spyOn(window, "focus").mockReturnValue();

  // Missing the button must neither upload anything nor open the file
  expect(drag(document.body, "drop", files)).toBe(false);
  expect(screen.queryByRole("menu")).toBeNull();

  const button = screen.getByTestId("soundboard_button");
  drag(document.body, "dragOver", files);
  expect(button.className).toMatch(/dropTarget/);
  // Highlighted only: the label, and so the size, stays the same
  expect(button).toHaveTextContent(/^Soundboard$/);
  expect(drag(button, "drop", files)).toBe(false);
  await screen.findByRole("menu");
  expect(button.className).not.toMatch(/dropTarget/);

  await screen.findByText(/Can't add "long.mp3": it is 8.00 s long/);

  // Listening first: one at a time, and nothing goes into the microphone
  const played: string[] = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
    async function (this: HTMLMediaElement) {
      played.push(this.src);
      return Promise.resolve();
    },
  );
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue();
  URL.createObjectURL = (f): string => `blob:${(f as File).name}`;
  URL.revokeObjectURL = vi.fn();
  await user.click(screen.getByRole("button", { name: "Play one.mp3" }));
  await user.click(screen.getByRole("button", { name: "Play two.ogg" }));
  expect(played).toEqual(["blob:one.mp3", "blob:two.ogg"]);
  expect(pause).toHaveBeenCalledTimes(1);
  screen.getByRole("button", { name: "Play one.mp3" });
  await user.click(screen.getByRole("button", { name: "Stop two.ogg" }));
  expect(pause).toHaveBeenCalledTimes(2);
  screen.getByRole("button", { name: "Play two.ogg" });
  expect(playIntoMicrophone).not.toHaveBeenCalled();

  const name = screen.getByRole("textbox", { name: "Name for two.ogg" });
  await user.clear(name);
  await user.type(name, "Second");
  await user.click(screen.getByRole("button", { name: "Upload all 2" }));

  // Both are under way before either has finished
  await waitFor(() =>
    expect(sent.map((s) => s.name)).toEqual(["one", "Second"]),
  );
  sent[1].finish(new Response("{}", { status: 201 }));
  sent[0].finish(
    new Response(JSON.stringify({ error: "the soundboard is full" }), {
      status: 409,
    }),
  );

  // The one that failed stays, to be tried again
  await screen.findByText("Uploaded 1 sound.");
  screen.getByText("the soundboard is full");
  screen.getByRole("textbox", { name: "Name for one.mp3" });
  expect(
    screen.queryByRole("textbox", { name: "Name for two.ogg" }),
  ).toBeNull();
  screen.getByRole("button", { name: "Upload" });
});
