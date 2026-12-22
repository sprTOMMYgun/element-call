/*
Copyright 2026 Panzermaus modification of Element Call.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/
// Modified 22 Dec 2026 (Panzermaus): see MODIFICATIONS.md

import {
  type FC,
  type ReactElement,
  type ReactNode,
  useCallback,
  useState,
} from "react";
import {
  Button,
  Menu,
  MenuItem,
  MenuScrollArea,
  MenuScrollSection,
  RadioInput,
} from "@vector-im/compound-web";
import {
  ChevronDownIcon,
  ChevronUpIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import styles from "./MediaMuteAndSwitchButton.module.css";
import ownStyles from "./ScreenShareQualityMenu.module.css";
import { ShareScreenButton } from "../button";
import { Config } from "../config/Config";
import {
  advancedScreenShare,
  screenShareBitrate,
  screenShareCodec,
  screenShareFramerate,
  screenShareResolution,
  useSetting,
  type VideoCodec,
} from "../settings/settings";
import { useRootElement } from "../RootElementContext";

const RESOLUTIONS: { id: string; label: string }[] = [
  { id: "3840x2160", label: "4K (2160p)" },
  { id: "2560x1440", label: "1440p" },
  { id: "1920x1080", label: "1080p" },
  { id: "1280x720", label: "720p" },
];
const FRAMERATES: { id: string; label: string }[] = [
  { id: "60", label: "60 fps" },
  { id: "30", label: "30 fps" },
  { id: "15", label: "15 fps" },
];
const CODECS: { id: string; label: string }[] = [
  { id: "vp8", label: "VP8" },
  { id: "vp9", label: "VP9" },
  { id: "h264", label: "H.264" },
  { id: "av1", label: "AV1" },
];

interface Defaults {
  resolution: string;
  framerate: number;
  codec: VideoCodec;
  bitrate: number;
}

/** What the server's config.json asks for, as the developer settings store it. */
function serverDefaults(): Defaults {
  const mq = Config.get().media_quality;
  const height = mq.screen_share.max_resolution;
  return {
    resolution: `${Math.round((height * 16) / 9)}x${height}`,
    framerate: mq.screen_share.max_framerate,
    codec: mq.video_codec as VideoCodec,
    bitrate: mq.screen_share.max_bitrate,
  };
}

interface Picks {
  resolution: string;
  framerate: string;
  codec: string;
}

/** The server's choices in the same form as Picks. */
function defaultPicks(d: Defaults): Picks {
  return {
    resolution: d.resolution,
    framerate: String(d.framerate),
    codec: d.codec,
  };
}

/**
 * The choices in effect, read from and written to the same settings as
 * Settings → Developer → Advanced screen share, so the two always agree.
 * Choosing the server's value for all three switches the advanced settings off,
 * so config.json is in charge again.
 */
function useQualityPicks(): [
  Picks,
  Picks,
  (field: keyof Picks, value: string) => void,
] {
  const [advanced] = useSetting(advancedScreenShare);
  const [resolution] = useSetting(screenShareResolution);
  const [framerate] = useSetting(screenShareFramerate);
  const [codec] = useSetting(screenShareCodec);

  const defaults = defaultPicks(serverDefaults());
  const picks: Picks = advanced
    ? { resolution, framerate: String(framerate), codec }
    : defaults;

  const pick = useCallback(
    (field: keyof Picks, value: string): void => {
      const d = serverDefaults();
      const dp = defaultPicks(d);
      const next = { ...picks, [field]: value };
      const allDefault =
        next.resolution === dp.resolution &&
        next.framerate === dp.framerate &&
        next.codec === dp.codec;
      if (!advancedScreenShare.getValue() && !allDefault) {
        // Turning the advanced settings on: start from the server's bitrate.
        screenShareBitrate.setValue(d.bitrate);
      }
      screenShareResolution.setValue(next.resolution);
      screenShareFramerate.setValue(Number(next.framerate));
      screenShareCodec.setValue(next.codec as VideoCodec);
      advancedScreenShare.setValue(!allDefault);
    },
    [picks],
  );
  return [picks, defaults, pick];
}

/** Adds the server's own value if it isn't in the list, and marks it. */
function withDefault(
  options: { id: string; label: string }[],
  defaultId: string,
  labelFor: (id: string) => string,
): { id: string; label: string }[] {
  const list = options.some((o) => o.id === defaultId)
    ? options
    : [{ id: defaultId, label: labelFor(defaultId) }, ...options];
  return list.map((o) =>
    o.id === defaultId ? { ...o, label: `${o.label} (Server default)` } : o,
  );
}

/** The menu itself, around whatever trigger it is given. */
const QualityMenu: FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sharing: boolean;
  trigger: ReactNode;
}> = ({ open, onOpenChange, sharing, trigger }) => {
  const rootElement = useRootElement();
  const [picks, defaults, pick] = useQualityPicks();

  const items = (
    field: keyof Picks,
    options: { id: string; label: string }[],
  ): ReactElement[] =>
    options.map(({ id, label }) => (
      <MenuItem
        as="div"
        hideChevron
        key={id}
        label={label}
        role="menuitemradio"
        aria-checked={picks[field] === id}
        Icon={
          <span inert>
            <RadioInput checked={picks[field] === id} onChange={(): void => {}} />
          </span>
        }
        onSelect={(e) => {
          e.preventDefault();
          pick(field, id);
        }}
      />
    ));

  return (
    <Menu
      className={styles.menu}
      title="Screen share quality"
      showTitle={false}
      open={open}
      onOpenChange={onOpenChange}
      side="bottom"
      align="end"
      collisionBoundary={rootElement}
      collisionPadding={16}
      trigger={trigger as ReactElement}
    >
      <MenuScrollArea>
        <MenuScrollSection title="Resolution">
          {items(
            "resolution",
            withDefault(RESOLUTIONS, defaults.resolution, (id) => `${id.split("x")[1]}p`),
          )}
        </MenuScrollSection>
        <MenuScrollSection title="Frame rate">
          {items(
            "framerate",
            withDefault(FRAMERATES, defaults.framerate, (id) => `${id} fps`),
          )}
        </MenuScrollSection>
        <MenuScrollSection title="Codec">
          {items(
            "codec",
            withDefault(CODECS, defaults.codec, (id) => id.toUpperCase()),
          )}
        </MenuScrollSection>
        <MenuItem
          as="div"
          hideChevron
          disabled
          label={
            sharing
              ? "Applies the next time you start sharing."
              : "Applies when you start sharing."
          }
          onSelect={(e) => e.preventDefault()}
        />
      </MenuScrollArea>
    </Menu>
  );
};

/** The screen share button with a ⌄ menu beside it, for the call's own control bar. */
export const ScreenShareQualityMenu: FC<{
  enabled: boolean;
  size: "md" | "lg";
  onClick: () => void;
  className?: string;
}> = ({ enabled, size, onClick, className }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div
      className={classNames(styles.container, className, {
        [styles.containerOpen]: menuOpen,
      })}
    >
      <ShareScreenButton
        size={size}
        enabled={enabled}
        onClick={onClick}
        data-testid="incall_screenshare"
      />
      <QualityMenu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        sharing={enabled}
        trigger={
          <Button
            iconOnly
            className={classNames(styles.menuButton, {
              [styles.chevronIconOpen]: menuOpen,
            })}
            Icon={menuOpen ? ChevronUpIcon : ChevronDownIcon}
            kind="tertiary"
            size="lg"
            aria-label="Screen share quality"
          />
        }
      />
    </div>
  );
};

/**
 * The same menu as a small button in the top corner of the call. Clients that
 * hide the call's own control bar and draw their own (like Cinny) still show it.
 */
export const ScreenShareQualityOverlay: FC<{ sharing: boolean }> = ({
  sharing,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className={ownStyles.overlay}>
      <QualityMenu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        sharing={sharing}
        trigger={
          <Button
            kind="secondary"
            size="md"
            Icon={menuOpen ? ChevronUpIcon : ChevronDownIcon}
            className={ownStyles.overlayButton}
            data-testid="screenshare_quality_overlay"
          >
            Share quality
          </Button>
        }
      />
    </div>
  );
};
