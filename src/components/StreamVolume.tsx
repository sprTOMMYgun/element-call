/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import { type FC, useEffect, useMemo, useState } from "react";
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
import { combineLatest, map, of, switchMap } from "rxjs";

import menuStyles from "./MediaMuteAndSwitchButton.module.css";
import styles from "./ScreenShareQualityMenu.module.css";
import { Slider } from "../Slider";
import { useRootElement } from "../RootElementContext";
import { useBehavior } from "../useBehavior";
import { type Behavior } from "../state/Behavior";
import { type ScreenShareViewModel } from "../state/media/ScreenShareViewModel";
import { type RemoteScreenShareViewModel } from "../state/media/RemoteScreenShareViewModel";

/** Each person's stream volume is remembered in this browser. */
const storageKey = (userId: string): string =>
  `panzermaus-stream-volume:${userId}`;

function savedVolume(userId: string): number | null {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (raw === null) return null;
    const v = Number(raw);
    return Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
  } catch {
    return null;
  }
}

function saveVolume(userId: string, volume: number): void {
  try {
    localStorage.setItem(storageKey(userId), String(volume));
  } catch {
    // Private browsing etc.: the volume just isn't remembered.
  }
}

/** Streams whose remembered volume has already been applied. */
const restored = new WeakSet<RemoteScreenShareViewModel>();

function restore(share: RemoteScreenShareViewModel): void {
  if (restored.has(share)) return;
  restored.add(share);
  const v = savedVolume(share.userId);
  if (v === null || v === 1) return;
  share.adjustPlaybackVolume(v);
  share.commitPlaybackVolume();
}

const StreamRow: FC<{ share: RemoteScreenShareViewModel }> = ({ share }) => {
  const name = useBehavior(share.displayName$);
  const volume = useBehavior(share.playbackVolume$);
  const muted = useBehavior(share.playbackMuted$);
  const percent = Math.round(volume * 100);
  return (
    <MenuScrollSection title={`${name}'s stream`}>
      <div
        className={styles.sliderRow}
        onKeyDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className={styles.sliderLabel}>
          <span>Volume</span>
          <span>{muted ? "Muted" : `${percent}%`}</span>
        </div>
        <Slider
          label={`${name}'s stream volume`}
          value={volume}
          min={0}
          max={1}
          step={0.01}
          onValueChange={(v) => share.adjustPlaybackVolume(v)}
          onValueCommit={(v) => {
            share.commitPlaybackVolume();
            if (v > 0) saveVolume(share.userId, v);
          }}
        />
      </div>
      <MenuItem
        as="div"
        hideChevron
        label={muted ? "🔊 Unmute this stream" : "🔇 Mute this stream"}
        onSelect={(e) => {
          e.preventDefault();
          share.togglePlaybackMuted();
        }}
      />
    </MenuScrollSection>
  );
};

/**
 * "Stream volume" button: one volume slider per person streaming with sound.
 * Shown only while someone else's screen share carries audio. It drives the
 * same volume as the call's own (hover-only) button on the stream itself.
 */
export const StreamVolumeButton: FC<{
  screenShares$: Behavior<ScreenShareViewModel[]>;
}> = ({ screenShares$ }) => {
  const rootElement = useRootElement();
  const [open, setOpen] = useState(false);
  const audible$ = useMemo(
    () =>
      screenShares$.pipe(
        switchMap((list) => {
          const remote = list.filter(
            (s): s is RemoteScreenShareViewModel => !s.local,
          );
          return remote.length === 0
            ? of([] as (RemoteScreenShareViewModel | null)[])
            : combineLatest(
                remote.map((s) =>
                  s.audioEnabled$.pipe(map((audio) => (audio ? s : null))),
                ),
              );
        }),
        map((list) =>
          list.filter((s): s is RemoteScreenShareViewModel => s !== null),
        ),
      ),
    [screenShares$],
  );
  const [audible, setAudible] = useState<RemoteScreenShareViewModel[]>([]);
  useEffect(() => {
    const sub = audible$.subscribe((list) => {
      list.forEach(restore);
      setAudible(list);
    });
    return (): void => sub.unsubscribe();
  }, [audible$]);
  useEffect(() => {
    if (audible.length === 0) setOpen(false);
  }, [audible.length]);

  if (audible.length === 0) return null;
  return (
    <Menu
      className={menuStyles.menu}
      title="Stream volume"
      showTitle={false}
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="end"
      collisionBoundary={rootElement}
      collisionPadding={16}
      trigger={
        <Button
          kind="secondary"
          size="md"
          Icon={open ? ChevronUpIcon : ChevronDownIcon}
          className={styles.overlayButton}
          data-testid="stream_volume_button"
        >
          Stream volume
        </Button>
      }
    >
      <MenuScrollArea>
        {audible.map((share) => (
          <StreamRow key={share.id} share={share} />
        ))}
      </MenuScrollArea>
    </Menu>
  );
};
