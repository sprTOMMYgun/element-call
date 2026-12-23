/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import {
  type FC,
  type PointerEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Button,
  Menu,
  MenuItem,
  MenuScrollArea,
  MenuScrollSection,
} from "@vector-im/compound-web";
import {
  ChevronDownIcon,
  ChevronUpIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import { type MatrixClient } from "matrix-js-sdk";
import {
  onSoundboardMessage,
  playIntoMicrophone,
  type PlayingSound,
  sendSoundboardMessage,
} from "@element-hq/matrixrtc-sdk";

import menuStyles from "./MediaMuteAndSwitchButton.module.css";
import styles from "./ScreenShareQualityMenu.module.css";
import { Slider } from "../Slider";
import { soundboardVolumeSetting, useSetting } from "../settings/settings";
import { useRootElement } from "../RootElementContext";
import { primeInputMeter } from "../audio/inputSensitivity";

const API = "/api/soundboard";
const MAX_BYTES = 1024 * 1024;
// Like Discord: "5 second" clips often run a little over (MP3 padding).
const MAX_SECONDS = 5.2;
const MAX_NAME = 32;

interface Sound {
  id: string;
  name: string;
  uploader: string;
  canDelete: boolean;
}

/** Proof of who we are for the soundboard service: a Matrix OpenID token. */
let cachedToken: { token: string; until: number } | undefined;
async function openIdToken(client: MatrixClient): Promise<string> {
  if (cachedToken && cachedToken.until > Date.now()) return cachedToken.token;
  const t = await client.getOpenIdToken();
  cachedToken = {
    token: t.access_token,
    until: Date.now() + Math.max(60, (t.expires_in ?? 3600) - 60) * 1000,
  };
  return t.access_token;
}

async function api(
  client: MatrixClient,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const token = await openIdToken(client);
  const response = await fetch(API + path, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `OpenID ${token}` },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `The soundboard said ${response.status}`);
  }
  return response;
}

/** Decodes audio without Web Audio output (works whatever the speakers are). */
async function decode(bytes: ArrayBuffer): Promise<AudioBuffer> {
  return new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.slice(0));
}

const audioCache = new Map<string, ArrayBuffer>();

async function soundBytes(client: MatrixClient, sound: Sound): Promise<ArrayBuffer> {
  let bytes = audioCache.get(sound.id);
  if (!bytes) {
    bytes = await (await api(client, `/sounds/${sound.id}`)).arrayBuffer();
    audioCache.set(sound.id, bytes);
  }
  return bytes;
}

/**
 * Your own queue: sounds you click play one after another. Everyone has their
 * own queue, so different people's sounds overlap.
 */
const queue: { sound: Sound; client: MatrixClient }[] = [];
let playing: PlayingSound | undefined;
let draining = false;
/** Where the queue reports problems and its length (set by the open menu). */
let report: (message: string | null) => void = () => {};
let setQueued: (n: number) => void = () => {};

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (queue.length > 0) {
      const { sound, client } = queue.shift()!;
      try {
        const bytes = await soundBytes(client, sound);
        const result = await playIntoMicrophone(
          await decode(bytes),
          soundboardVolumeSetting.getValue(),
        );
        if (result === "muted" || result === "no-microphone") {
          queue.length = 0;
          report(
            result === "muted"
              ? "Unmute your microphone to play sounds."
              : "Your microphone isn't in the call, so sounds can't be sent.",
          );
          break;
        }
        playing = result;
        setQueued(queue.length + 1);
        await result.ended;
      } catch (e) {
        report(e instanceof Error ? e.message : String(e));
      } finally {
        playing = undefined;
        setQueued(queue.length);
      }
    }
  } finally {
    draining = false;
  }
}

/** Stops the sound playing now and empties your queue. */
function stopAllLocal(): void {
  queue.length = 0;
  playing?.stop();
  playing = undefined;
  setQueued(0);
}

/**
 * The shared soundboard: play sounds into your microphone so everyone in the
 * call hears them (your clicks queue up and play one after another), stop all
 * sounds for everyone, upload your own (up to 5.2 seconds, 1 MB), and delete
 * your own.
 */
const SoundboardMenu: FC<{
  client: MatrixClient;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
}> = ({ client, open, onOpenChange, trigger }) => {
  const rootElement = useRootElement();
  const [sounds, setSounds] = useState<Sound[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [playMessage, setPlayMessage] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement | null>(null);
  const [volume, setVolume] = useSetting(soundboardVolumeSetting);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  setQueued = setQueuedCount;
  const fileInput = useRef<HTMLInputElement | null>(null);
  // The file picker takes the focus, which the menu reads as a click
  // elsewhere; it is held open until the picker is done.
  const choosingFile = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const r = await api(client, "/sounds");
      setSounds((await r.json()) as Sound[]);
    } catch (e) {
      setPlayMessage(e instanceof Error ? e.message : String(e));
    }
  }, [client]);

  const changeOpen = (o: boolean): void => {
    if (!o && choosingFile.current) return;
    if (o) {
      primeInputMeter();
      setPlayMessage(null);
      setSearch("");
      void refresh();
    }
    onOpenChange(o);
  };

  report = setPlayMessage;

  // Every word typed has to be somewhere in the name
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = sounds?.filter((sound) => {
    const soundName = sound.name.toLowerCase();
    return words.every((word) => soundName.includes(word));
  });

  // The menu moves the focus to whatever the mouse passes over, which would
  // take it out of the search box in the middle of typing.
  const keepSearchFocus = (e: PointerEvent): void => {
    if (document.activeElement === searchInput.current) e.preventDefault();
  };

  const play = (sound: Sound): void => {
    setPlayMessage(null);
    queue.push({ sound, client });
    setQueued(queue.length + (playing ? 1 : 0));
    void drain();
  };

  const stopAll = (): void => {
    stopAllLocal();
    sendSoundboardMessage({ type: "stop-all" }).catch((e: unknown) =>
      console.warn("Couldn't tell the others to stop", e),
    );
    setPlayMessage("Stopped all sounds for everyone.");
  };

  const remove = async (sound: Sound): Promise<void> => {
    if (!window.confirm(`Delete "${sound.name}" from the soundboard?`)) return;
    try {
      await api(client, `/sounds/${sound.id}`, { method: "DELETE" });
      audioCache.delete(sound.id);
      await refresh();
    } catch (e) {
      setPlayMessage(e instanceof Error ? e.message : String(e));
    }
  };

  const choose = async (f: File | undefined): Promise<void> => {
    setFile(null);
    setMessage(null);
    if (!f) return;
    if (f.size > MAX_BYTES) {
      setMessage(`That file is ${(f.size / 1024 / 1024).toFixed(2)} MB; the limit is 1 MB.`);
      return;
    }
    try {
      const audio = await decode(await f.arrayBuffer());
      if (audio.duration > MAX_SECONDS) {
        setMessage(
          `That sound is ${audio.duration.toFixed(2)} s long; the limit is ${MAX_SECONDS} s. Trim it a little and try again.`,
        );
        return;
      }
    } catch {
      setMessage("That file doesn't look like audio this browser can play.");
      return;
    }
    setFile(f);
    setName(f.name.replace(/\.[^.]+$/, "").slice(0, MAX_NAME));
  };

  const upload = async (): Promise<void> => {
    if (!file || !name.trim()) return;
    setBusy(true);
    try {
      await api(client, "/sounds", {
        method: "POST",
        headers: { "X-Sound-Name": encodeURIComponent(name.trim()) },
        body: file,
      });
      setFile(null);
      setName("");
      if (fileInput.current) fileInput.current.value = "";
      await refresh();
      setMessage("Uploaded.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Menu
      className={menuStyles.menu}
      title="Soundboard"
      showTitle={false}
      open={open}
      onOpenChange={changeOpen}
      side="bottom"
      align="end"
      collisionBoundary={rootElement}
      collisionPadding={16}
      trigger={trigger}
    >
      <MenuScrollArea>
        <MenuScrollSection title="Sounds">
          {sounds === null && (
            <MenuItem as="div" hideChevron disabled label="Loading…" onSelect={(e) => e.preventDefault()} />
          )}
          {sounds?.length === 0 && (
            <MenuItem as="div" hideChevron disabled label="No sounds yet: upload one below." onSelect={(e) => e.preventDefault()} />
          )}
          {sounds && sounds.length > 0 && (
            <div
              role="search"
              className={styles.uploadRow}
              onKeyDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <input
                ref={searchInput}
                type="search"
                className={styles.uploadName}
                value={search}
                placeholder="Search sounds"
                aria-label="Search sounds"
                onChange={(e) => setSearch(e.target.value)}
              />
              {matches?.length === 0 && <span>No sounds match your search.</span>}
            </div>
          )}
          {matches?.map((sound) => (
            <MenuItem
              as="div"
              hideChevron
              key={sound.id}
              label={`▶ ${sound.name}`}
              onPointerMove={keepSearchFocus}
              onPointerLeave={keepSearchFocus}
              onSelect={(e) => {
                e.preventDefault();
                play(sound);
              }}
            >
              {sound.canDelete && (
                <button
                  type="button"
                  className={styles.soundDelete}
                  aria-label={`Delete ${sound.name}`}
                  title="Delete"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    void remove(sound);
                  }}
                >
                  ✕
                </button>
              )}
            </MenuItem>
          ))}
          {playMessage && (
            <MenuItem as="div" hideChevron disabled label={playMessage} onSelect={(e) => e.preventDefault()} />
          )}
          <MenuItem
            as="div"
            hideChevron
            kind="critical"
            onPointerMove={keepSearchFocus}
            onPointerLeave={keepSearchFocus}
            label={
              queuedCount > 0
                ? `■ Stop all sounds for everyone (${queuedCount} in your queue)`
                : "■ Stop all sounds for everyone"
            }
            onSelect={(e) => {
              e.preventDefault();
              stopAll();
            }}
          />
        </MenuScrollSection>
        <MenuScrollSection title="Volume (how loud others hear sounds)">
          <div
            className={styles.sliderRow}
            onKeyDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Slider
              label="Soundboard volume"
              value={volume}
              min={0}
              max={1}
              step={0.05}
              onValueChange={setVolume}
            />
          </div>
        </MenuScrollSection>
        <MenuScrollSection title="Upload a sound (5 seconds, 1 MB max)">
          <div
            className={styles.uploadRow}
            onKeyDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <input
              ref={(input) => {
                fileInput.current = input;
                if (!input) return;
                // Closing the picker without choosing fires "cancel", not "change".
                input.oncancel = (): void => {
                  choosingFile.current = false;
                };
              }}
              type="file"
              accept="audio/*"
              onClick={() => {
                choosingFile.current = true;
              }}
              onChange={(e) => {
                choosingFile.current = false;
                void choose(e.target.files?.[0]);
              }}
            />
            {file && (
              <>
                <input
                  type="text"
                  className={styles.uploadName}
                  value={name}
                  maxLength={MAX_NAME}
                  placeholder="Name"
                  onChange={(e) => setName(e.target.value)}
                />
                <Button
                  size="md"
                  kind="primary"
                  disabled={busy || !name.trim()}
                  onClick={() => void upload()}
                >
                  {busy ? "Uploading…" : "Upload"}
                </Button>
              </>
            )}
            {message && <span className={styles.uploadMessage}>{message}</span>}
          </div>
        </MenuScrollSection>
      </MenuScrollArea>
    </Menu>
  );
};

/** The Soundboard button for the top corner of the call. */
export const SoundboardButton: FC<{ client: MatrixClient }> = ({ client }) => {
  const [open, setOpen] = useState(false);
  // Anyone's "Stop all sounds" stops your sounds too, menu open or not.
  useEffect(
    () =>
      onSoundboardMessage((message) => {
        if ((message as { type?: string })?.type === "stop-all") {
          stopAllLocal();
          report("Someone stopped all sounds.");
        }
      }),
    [],
  );
  return (
    <SoundboardMenu
      client={client}
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button
          kind="secondary"
          size="md"
          Icon={open ? ChevronUpIcon : ChevronDownIcon}
          className={styles.overlayButton}
          data-testid="soundboard_button"
        >
          Soundboard
        </Button>
      }
    />
  );
};
