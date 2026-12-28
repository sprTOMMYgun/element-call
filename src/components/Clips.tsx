/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { type FC, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Button,
  MenuItem,
  MenuScrollSection,
  RadioInput,
  ToggleMenuItem,
} from "@vector-im/compound-web";
import {
  type ClipSource,
  onClipNotice,
  sendClipNotice,
} from "@element-hq/matrixrtc-sdk";
import { logger } from "matrix-js-sdk/lib/logger";
import { BehaviorSubject } from "rxjs";

import styles from "./ScreenShareQualityMenu.module.css";
import { Toast } from "../Toast";
import { useRootElement } from "../RootElementContext";
import { useBehavior } from "../useBehavior";
import {
  clipsEnabledSetting,
  qualityMenuHelpSetting,
  useSetting,
} from "../settings/settings";
import {
  ClipRecorder,
  clipsSupported,
  clipStreams,
} from "../clips/clipRecorder";

/** How often others are told; without news for longer, they assume it's off. */
const NOTICE_INTERVAL = 5_000;
const NOTICE_EXPIRY = 12_000;

/** Which stream to record, for when there are several. */
const chosenStream$ = new BehaviorSubject<string | null>(null);

/** The streams in the call, looked up every second. */
function useClipStreams(): ClipSource[] {
  const [streams, setStreams] = useState<ClipSource[]>([]);
  useEffect(() => {
    const look = (): void => {
      const now = clipStreams();
      setStreams((old) =>
        old.length === now.length && old.every((s, i) => s === now[i])
          ? old
          : now,
      );
    };
    look();
    const timer = setInterval(look, 1000);
    return (): void => clearInterval(timer);
  }, []);
  return streams;
}

/** The stream being recorded: the chosen one, else yours, else the first. */
export function pickStream(
  streams: ClipSource[],
  chosen: string | null,
): ClipSource | undefined {
  return streams.find((s) => s.id === chosen) ?? streams[0];
}

/** Whether anyone in the call (besides you) has said they keep clips. */
function useOthersClipping(): boolean {
  const [others, setOthers] = useState(false);
  useEffect(() => {
    const heard = new Map<string, number>();
    const update = (): void => {
      for (const [identity, at] of heard)
        if (Date.now() - at > NOTICE_EXPIRY) heard.delete(identity);
      setOthers(heard.size > 0);
    };
    const stop = onClipNotice((identity, on) => {
      if (on) heard.set(identity, Date.now());
      else heard.delete(identity);
      update();
    });
    const timer = setInterval(update, 1000);
    return (): void => {
      stop();
      clearInterval(timer);
    };
  }, []);
  return others;
}

function clipName(now: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()];
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()];
  return `Clip ${date.map(two).join("-")} ${time.map(two).join(".")}.mp4`;
}

function download(file: Blob): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = clipName(new Date());
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/**
 * The Clip button (while there's a stream and clips are on) and the notice
 * that someone in the call keeps the last minute.
 */
export const ClipButton: FC = () => {
  const [enabled] = useSetting(clipsEnabledSetting);
  const chosen = useBehavior(chosenStream$);
  const streams = useClipStreams();
  const othersClipping = useOthersClipping();
  const rootElement = useRootElement();
  const recorder = useRef<ClipRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const stream =
    enabled && clipsSupported() ? pickStream(streams, chosen) : undefined;

  useEffect(() => {
    if (stream === undefined) return;
    let current: ClipRecorder;
    try {
      current = new ClipRecorder(stream, (reason) => {
        logger.warn(`Clips stopped: ${reason}`);
        current.stop();
        if (recorder.current === current) recorder.current = null;
        setRecording(false);
        setMessage(`Clips don't work right now: ${reason}`);
      });
    } catch (e) {
      logger.warn("Clips could not start", e);
      return;
    }
    recorder.current = current;
    setRecording(true);
    return (): void => {
      current.stop();
      if (recorder.current === current) recorder.current = null;
      setRecording(false);
    };
  }, [stream]);

  useEffect(() => {
    if (!recording) return;
    const tell = (on: boolean): void =>
      void sendClipNotice(on).catch((e) =>
        logger.warn("Could not tell the call about clips", e),
      );
    tell(true);
    const timer = setInterval(() => tell(true), NOTICE_INTERVAL);
    return (): void => {
      clearInterval(timer);
      tell(false);
    };
  }, [recording]);

  const save = async (): Promise<void> => {
    if (recorder.current === null || saving) return;
    setSaving(true);
    try {
      const clip = await recorder.current.save();
      if (clip === null) {
        setMessage("There's nothing to clip yet. Try again in a moment.");
      } else {
        download(clip.file);
        setMessage(
          `Saved the last ${Math.round(clip.seconds)} seconds to your downloads`,
        );
      }
    } catch (e) {
      logger.warn("Could not save the clip", e);
      setMessage(
        `Couldn't save the clip: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const dismiss = useCallback(() => setMessage(null), []);
  return (
    <>
      {(recording || othersClipping) && (
        <span
          className={styles.clipNotice}
          data-testid="clip_notice"
          title="Someone here is keeping the last minute of a stream, with everyone's voices, so they can save it as a clip."
        >
          Clips on
        </span>
      )}
      {recording && (
        <Button
          kind="secondary"
          size="md"
          className={styles.overlayButton}
          title="Save the last minute of the stream"
          data-testid="clip_button"
          onClick={() => void save()}
        >
          Clip
        </Button>
      )}
      {/* Outside the row of buttons, which it would otherwise push aside */}
      {createPortal(
        <Toast
          open={message !== null}
          onDismiss={dismiss}
          autoDismiss={5000}
          modal={false}
        >
          {message ?? ""}
        </Toast>,
        rootElement ?? document.body,
      )}
    </>
  );
};

/** A stream's name for the menu. */
function streamName(stream: ClipSource, streams: ClipSource[]): string {
  const user = /^@([^:]+):/.exec(stream.identity)?.[1];
  if (!stream.isLocal && user === undefined)
    return `Stream ${streams.indexOf(stream) + 1}`;
  const name = stream.isLocal ? "Your stream" : `${user}'s stream`;
  // Someone sharing two monitors has two
  const theirs = streams.filter((s) => s.identity === stream.identity);
  return theirs.length > 1 ? `${name} ${theirs.indexOf(stream) + 1}` : name;
}

/** The clips part of the Quality menu. */
export const ClipsSection: FC = () => {
  const [enabled, setEnabled] = useSetting(clipsEnabledSetting);
  const [showHelp] = useSetting(qualityMenuHelpSetting);
  const chosen = useBehavior(chosenStream$);
  const streams = useClipStreams();
  if (!clipsSupported()) return null;
  const current = pickStream(streams, chosen);
  return (
    <MenuScrollSection title="Clips">
      <ToggleMenuItem
        label="Keep the last minute of streams"
        checked={enabled}
        onSelect={(e) => {
          e.preventDefault();
          setEnabled(!enabled);
        }}
      />
      {enabled &&
        streams.length > 1 &&
        streams.map((stream) => (
          <MenuItem
            key={stream.id}
            as="div"
            role="menuitemradio"
            aria-checked={stream === current}
            hideChevron
            Icon={
              <span inert>
                <RadioInput
                  checked={stream === current}
                  onChange={(): void => {}}
                />
              </span>
            }
            label={streamName(stream, streams)}
            onSelect={(e) => {
              e.preventDefault();
              chosenStream$.next(stream.id);
            }}
          />
        ))}
      {showHelp && (
        <MenuItem
          as="div"
          hideChevron
          disabled
          label="Adds a Clip button during streams, which saves the last minute with everyone's voices to your PC. Turning this off stops your own clips, not other people's."
          onSelect={(e) => e.preventDefault()}
        />
      )}
    </MenuScrollSection>
  );
};
