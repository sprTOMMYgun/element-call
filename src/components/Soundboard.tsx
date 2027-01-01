/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import {
  type FC,
  type PointerEvent,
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
import classNames from "classnames";
import { type MatrixClient } from "matrix-js-sdk";
import {
  getLiveMicrophone,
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
/** How many files are sent at the same time. */
const PARALLEL_UPLOADS = 4;

/** A file waiting to be uploaded under the name shown (and editable). */
interface PendingUpload {
  id: number;
  file: File;
  name: string;
  error?: string;
}
let nextPendingId = 0;

/** Why a file can't go on the soundboard, or null if it can. */
async function problemWith(file: File): Promise<string | null> {
  if (file.size > MAX_BYTES)
    return `it is ${(file.size / 1024 / 1024).toFixed(2)} MB; the limit is 1 MB.`;
  try {
    const audio = await decode(await file.arrayBuffer());
    if (audio.duration > MAX_SECONDS)
      return `it is ${audio.duration.toFixed(2)} s long; the limit is ${MAX_SECONDS} s.`;
  } catch {
    return "it doesn't look like audio this browser can play.";
  }
  return null;
}

/**
 * Lets files be dropped on the Soundboard button. (The menu can't be the
 * target: it closes as soon as you switch to the window with the files.)
 * Returns whether files are being dragged over the call.
 */
function useDroppedFiles(onFiles: (files: File[]) => void): boolean {
  const [dragging, setDragging] = useState(false);
  const latest = useRef(onFiles);
  useEffect(() => {
    latest.current = onFiles;
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (): void => {
      clearTimeout(timer);
      setDragging(false);
    };
    // File inputs take drops by themselves
    const ours = (e: DragEvent): boolean =>
      !!e.dataTransfer?.types.includes("Files") &&
      !(e.target instanceof HTMLInputElement && e.target.type === "file");
    const onButton = (e: DragEvent): boolean =>
      e.target instanceof Element &&
      e.target.closest("[data-soundboard-drop]") !== null;
    const over = (e: DragEvent): void => {
      if (!ours(e)) return;
      // Also when the button is missed: the browser would otherwise open the
      // file in place of the call
      e.preventDefault();
      e.dataTransfer!.dropEffect = onButton(e) ? "copy" : "none";
      setDragging(true);
      // Repeats for as long as the drag is over the call, even when still
      clearTimeout(timer);
      timer = setTimeout(end, 1000);
    };
    const leave = (e: DragEvent): void => {
      if (e.relatedTarget === null) end();
    };
    const drop = (e: DragEvent): void => {
      end();
      if (!ours(e)) return;
      e.preventDefault();
      if (onButton(e)) latest.current([...e.dataTransfer!.files]);
    };
    document.addEventListener("dragover", over);
    document.addEventListener("dragleave", leave);
    document.addEventListener("drop", drop);
    return (): void => {
      clearTimeout(timer);
      document.removeEventListener("dragover", over);
      document.removeEventListener("dragleave", leave);
      document.removeEventListener("drop", drop);
    };
  }, []);
  return dragging;
}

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

/** An intro that couldn't start this soon after joining is skipped. */
const INTRO_WAIT_MS = 30_000;
/** The others need a moment to start receiving (and decrypting) a new microphone. */
const INTRO_SETTLE_MS = 2000;
/** One intro for each time the call is opened, not after every reconnection. */
let introDone = false;

const sleep = async (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Browsers can refuse to start audio; the microphone would get stuck waiting for it. */
async function audioMayStart(): Promise<boolean> {
  const context = new AudioContext();
  try {
    await Promise.race([context.resume(), sleep(500)]);
    return context.state === "running";
  } finally {
    void context.close();
  }
}

/**
 * Plays the intro sound you chose (in Cinny: Settings > Account) to everyone,
 * once your microphone is being sent. If you join muted it plays when you
 * unmute, unless that takes too long.
 */
async function playIntro(
  client: MatrixClient,
  cancelled: () => boolean,
): Promise<void> {
  const giveUp = Date.now() + INTRO_WAIT_MS;
  const response = await api(client, "/intro");
  const { sound } = (await response.json()) as { sound: Sound | null };
  if (!sound) return;
  await soundBytes(client, sound);
  let sendingSince: number | undefined;
  while (!cancelled() && !introDone && Date.now() < giveUp) {
    const mic = getLiveMicrophone();
    if (!mic || mic.isMuted) sendingSince = undefined;
    else {
      sendingSince ??= Date.now();
      if (
        Date.now() - sendingSince >= INTRO_SETTLE_MS &&
        (await audioMayStart()) &&
        !cancelled() &&
        !introDone
      ) {
        introDone = true;
        queue.push({ sound, client });
        await drain();
        return;
      }
    }
    await sleep(250);
  }
}

/**
 * The shared soundboard: play sounds into your microphone so everyone in the
 * call hears them (your clicks queue up and play one after another), stop all
 * sounds for everyone, upload your own (up to 5.2 seconds, 1 MB; several at
 * once, from the file picker or dropped on the button), and delete your own.
 */
const SoundboardMenu: FC<{
  client: MatrixClient;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}> = ({ client, open, onOpenChange }) => {
  const rootElement = useRootElement();
  const [sounds, setSounds] = useState<Sound[] | null>(null);
  const [messages, setMessages] = useState<string[]>([]);
  const [playMessage, setPlayMessage] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement | null>(null);
  const [volume, setVolume] = useSetting(soundboardVolumeSetting);
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [busy, setBusy] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  setQueued = setQueuedCount;
  // Listening to a file before uploading it: an ordinary audio element, so only
  // you hear it and nothing goes into the microphone
  const preview = useRef<HTMLAudioElement | null>(null);
  const [previewing, setPreviewing] = useState<number | null>(null);
  const stopPreview = useCallback((): void => {
    const audio = preview.current;
    if (!audio) return;
    preview.current = null;
    audio.pause();
    URL.revokeObjectURL(audio.src);
    setPreviewing(null);
  }, []);
  useEffect(() => stopPreview, [stopPreview]);
  const uploadRow = useRef<HTMLDivElement | null>(null);
  // The uploads are below the sounds, out of sight when there are many
  const showUploads = useRef(false);
  useEffect(() => {
    if (!open || !showUploads.current || !uploadRow.current) return;
    showUploads.current = false;
    uploadRow.current.scrollIntoView?.({ block: "end" });
  }, [open, pending, messages]);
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
    } else stopPreview();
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

  const addFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return;
    setMessages([`Checking ${files.length === 1 ? "1 file" : `${files.length} files`}…`]);
    const checked = await Promise.all(
      files.map(async (file) => ({ file, problem: await problemWith(file) })),
    );
    showUploads.current = true;
    setPending((current) => [
      ...current,
      ...checked
        .filter(({ problem }) => problem === null)
        .map(({ file }) => ({
          id: nextPendingId++,
          file,
          name: file.name.replace(/\.[^.]+$/, "").slice(0, MAX_NAME),
        })),
    ]);
    setMessages(
      checked
        .filter(({ problem }) => problem !== null)
        .map(({ file, problem }) => `Can't add "${file.name}": ${problem}`),
    );
  };

  const change = (id: number, changes: Partial<PendingUpload>): void =>
    setPending((current) =>
      current.map((p) => (p.id === id ? { ...p, ...changes } : p)),
    );
  const discard = (id: number): void => {
    if (id === previewing) stopPreview();
    setPending((current) => current.filter((p) => p.id !== id));
  };

  const togglePreview = ({ id, file }: PendingUpload): void => {
    stopPreview();
    if (id === previewing) return;
    const audio = new Audio(URL.createObjectURL(file));
    audio.volume = volume;
    audio.onended = (): void => {
      if (preview.current === audio) stopPreview();
    };
    preview.current = audio;
    setPreviewing(id);
    audio.play().catch((e: unknown) => {
      // Stopping it before it got going isn't a problem to report
      if (preview.current !== audio) return;
      stopPreview();
      change(id, { error: e instanceof Error ? e.message : String(e) });
    });
  };

  const uploadAll = async (): Promise<void> => {
    const waiting = pending.filter((p) => p.name.trim());
    if (waiting.length === 0) return;
    stopPreview();
    setBusy(true);
    setMessages([]);
    let uploaded = 0;
    const worker = async (): Promise<void> => {
      for (let p = waiting.shift(); p; p = waiting.shift()) {
        const { id, file, name } = p;
        try {
          await api(client, "/sounds", {
            method: "POST",
            headers: { "X-Sound-Name": encodeURIComponent(name.trim()) },
            body: file,
          });
          uploaded++;
          discard(id);
        } catch (e) {
          // It stays in the list, to be tried again
          change(id, { error: e instanceof Error ? e.message : String(e) });
        }
      }
    };
    try {
      // Fetched once here, rather than by every upload at the same time
      await openIdToken(client);
      await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, worker));
      await refresh();
      if (uploaded > 0)
        setMessages([
          uploaded === 1 ? "Uploaded 1 sound." : `Uploaded ${uploaded} sounds.`,
        ]);
    } catch (e) {
      setMessages([e instanceof Error ? e.message : String(e)]);
    } finally {
      setBusy(false);
    }
  };

  const dragging = useDroppedFiles((files) => {
    window.focus();
    setPlayMessage(null);
    setSearch("");
    void refresh();
    onOpenChange(true);
    void addFiles(files);
  });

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
      trigger={
        <Button
          kind="secondary"
          size="md"
          Icon={open ? ChevronUpIcon : ChevronDownIcon}
          className={classNames(styles.overlayButton, {
            [styles.dropTarget]: dragging,
          })}
          data-testid="soundboard_button"
          data-soundboard-drop
        >
          Soundboard
        </Button>
      }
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
        <MenuScrollSection title="Upload sounds (5 seconds, 1 MB max each)">
          <div
            ref={uploadRow}
            className={styles.uploadRow}
            onKeyDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <input
              ref={(input) => {
                if (!input) return;
                // Closing the picker without choosing fires "cancel", not "change".
                input.oncancel = (): void => {
                  choosingFile.current = false;
                };
              }}
              type="file"
              accept="audio/*"
              multiple
              aria-label="Choose sounds to upload"
              onClick={() => {
                choosingFile.current = true;
              }}
              onChange={(e) => {
                choosingFile.current = false;
                const files = [...(e.target.files ?? [])];
                // So that the same file can be chosen again later
                e.target.value = "";
                void addFiles(files);
              }}
            />
            <span>Or drag files onto the Soundboard button.</span>
            {pending.map((p) => (
              <div key={p.id}>
                <div className={styles.pendingRow}>
                  <button
                    type="button"
                    className={styles.previewButton}
                    disabled={busy}
                    aria-label={`${previewing === p.id ? "Stop" : "Play"} ${p.file.name}`}
                    title={
                      previewing === p.id
                        ? "Stop"
                        : `Play ${p.file.name} (only you hear it)`
                    }
                    onClick={() => togglePreview(p)}
                  >
                    {previewing === p.id ? "■" : "▶"}
                  </button>
                  <input
                    type="text"
                    className={styles.uploadName}
                    value={p.name}
                    maxLength={MAX_NAME}
                    disabled={busy}
                    placeholder="Name"
                    aria-label={`Name for ${p.file.name}`}
                    onChange={(e) => change(p.id, { name: e.target.value })}
                  />
                  <button
                    type="button"
                    className={styles.soundDelete}
                    disabled={busy}
                    aria-label={`Don't upload ${p.file.name}`}
                    title="Don't upload"
                    onClick={() => discard(p.id)}
                  >
                    ✕
                  </button>
                </div>
                {p.error && (
                  <span className={styles.uploadMessage}>{p.error}</span>
                )}
              </div>
            ))}
            {pending.length > 0 && (
              <Button
                size="md"
                kind="primary"
                disabled={busy || !pending.some((p) => p.name.trim())}
                onClick={() => void uploadAll()}
              >
                {busy
                  ? `Uploading… (${pending.length} left)`
                  : pending.length === 1
                    ? "Upload"
                    : `Upload all ${pending.length}`}
              </Button>
            )}
            {messages.map((message) => (
              <span key={message} className={styles.uploadMessage}>
                {message}
              </span>
            ))}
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
  useEffect(() => {
    if (introDone) return;
    let gone = false;
    playIntro(client, () => gone).catch((e: unknown) =>
      console.warn("Couldn't play your intro sound", e),
    );
    return (): void => {
      gone = true;
    };
  }, [client]);
  return <SoundboardMenu client={client} open={open} onOpenChange={setOpen} />;
};
