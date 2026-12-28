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
  useEffect,
  useState,
} from "react";
import {
  Button,
  CheckboxMenuItem,
  Menu,
  MenuItem,
  MenuScrollArea,
  MenuScrollSection,
  RadioInput,
  ToggleMenuItem,
} from "@vector-im/compound-web";
import {
  ChevronDownIcon,
  ChevronUpIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";
import {
  applyLiveQuality,
  setMicrophoneChannels,
  setMicrophoneCrunch,
} from "@element-hq/matrixrtc-sdk";

import styles from "./MediaMuteAndSwitchButton.module.css";
import ownStyles from "./ScreenShareQualityMenu.module.css";
import { ShareScreenButton } from "../button";
import { Config } from "../config/Config";
import {
  audioBitrateSetting,
  audioStereoSetting,
  crunchSetting,
  audioSendLeftSetting,
  audioSendRightSetting,
  audioSwapChannelsSetting,
  inputSensitivitySetting,
  hideOwnStreamSetting,
  qualityMenuHelpSetting,
  autoGainControlSetting,
  echoCancellationSetting,
  noiseSuppressionSetting,
  advancedScreenShare,
  screenShareBitrate,
  screenShareCodec,
  screenShareFramerate,
  screenShareResolution,
  useSetting,
  type VideoCodec,
} from "../settings/settings";
import { useRootElement } from "../RootElementContext";
import { Slider } from "../Slider";
import { ClipsSection } from "./Clips";
import { serverAudio } from "../config/effectiveMediaQuality";
import {
  currentInputLevel,
  inputMeterRunning,
  MIN_LEVEL,
  primeInputMeter,
  startInputSensitivity,
} from "../audio/inputSensitivity";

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
      // Resolution and frame rate also change on a share already running;
      // the codec can only change when a share starts.
      if (field !== "codec") {
        const [width, height] = next.resolution.split("x").map(Number);
        applyLiveQuality({
          screenShare: {
            width,
            height,
            frameRate: Number(next.framerate),
            maxBitrate: allDefault ? d.bitrate : screenShareBitrate.getValue(),
          },
        }).catch((e: unknown) =>
          console.warn("Couldn't change the running screen share", e),
        );
      }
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

/** Applies the channel switches (swap, left, right) and Crunch to the microphone being sent. */
function applyChannels(): void {
  setMicrophoneCrunch(crunchSetting.getValue()).catch(() => {});
  const stereo = audioStereoSetting.getValue() ?? serverAudio().stereo;
  setMicrophoneChannels({
    swap: stereo && audioSwapChannelsSetting.getValue(),
    left: !stereo || audioSendLeftSetting.getValue(),
    right: !stereo || audioSendRightSetting.getValue(),
  }).catch((err: unknown) =>
    console.warn("Couldn't apply the microphone channel settings", err),
  );
}

/** Opus bitrates the slider steps through, in bits per second (Opus's 6 kbps minimum to its maximum). */
const BITRATES = [
  6_000, 8_000, 12_000, 16_000, 24_000, 32_000, 48_000, 64_000, 96_000, 128_000,
  160_000, 192_000, 256_000, 320_000, 384_000, 448_000, 510_000,
];

function nearestStep(bitrate: number): number {
  let best = 0;
  BITRATES.forEach((b, i) => {
    if (Math.abs(b - bitrate) < Math.abs(BITRATES[best] - bitrate)) best = i;
  });
  return best;
}

const kbps = (b: number): string => `${Math.round(b / 1000)} kbps`;

/** Crunch: a bit-crusher on everything you send. Applies straight away. */
const Crunch: FC = () => {
  const [amount, setAmount] = useSetting(crunchSetting);
  return (
    <div
      className={ownStyles.sliderRow}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        e.stopPropagation();
        primeInputMeter();
      }}
    >
      <div className={ownStyles.sliderLabel}>
        <span>Crunch</span>
        <span>{amount === 0 ? "Off" : `${Math.round(amount * 100)}%`}</span>
      </div>
      <Slider
        label="Crunch"
        value={amount}
        min={0}
        max={1}
        step={0.05}
        onValueChange={setAmount}
        onValueCommit={(v) =>
          setMicrophoneCrunch(v).catch((e: unknown) =>
            console.warn("Couldn't change the Crunch", e),
          )
        }
        tooltipFormatter={(v) => (v === 0 ? "Off" : `${Math.round(v * 100)}%`)}
      />
    </div>
  );
};

const DEFAULT_SENSITIVITY = -50;

/** Discord-style input sensitivity: a switch, the live level and the threshold. */
const InputSensitivity: FC = () => {
  const [threshold] = useSetting(inputSensitivitySetting);
  const [level, setLevel] = useState(MIN_LEVEL);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (threshold === null) return;
    const timer = setInterval(() => {
      setLevel(currentInputLevel());
      setRunning(inputMeterRunning());
    }, 50);
    return (): void => clearInterval(timer);
  }, [threshold]);

  const percent = (db: number): number =>
    Math.round(((db - MIN_LEVEL) / -MIN_LEVEL) * 100);

  return (
    <>
      <ToggleMenuItem
        label="Input sensitivity"
        checked={threshold !== null}
        onSelect={(e) => {
          e.preventDefault();
          primeInputMeter();
          inputSensitivitySetting.setValue(
            threshold === null ? DEFAULT_SENSITIVITY : null,
          );
        }}
      />
      {threshold !== null && (
        <div
          className={ownStyles.sliderRow}
          onKeyDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => {
            e.stopPropagation();
            primeInputMeter();
          }}
        >
          <div className={ownStyles.sliderLabel}>
            <span>Send when louder than</span>
            <span>{threshold} dB</span>
          </div>
          <div
            className={ownStyles.meter}
            style={{
              ["--threshold" as string]: `${percent(threshold)}%`,
            }}
            aria-hidden
          >
            <div
              className={classNames(ownStyles.meterLevel, {
                [ownStyles.meterOpen]: level >= threshold,
              })}
              style={{ width: `${percent(level)}%` }}
            />
            <div className={ownStyles.meterMark} />
          </div>
          {!running && (
            <span className={ownStyles.meterNote}>
              Not hearing your mic yet. Click the slider to start the meter.
              Until then your mic is sent as normal.
            </span>
          )}
          <Slider
            label="Input sensitivity"
            value={threshold}
            min={MIN_LEVEL}
            max={0}
            step={1}
            onValueChange={(v) => inputSensitivitySetting.setValue(v)}
            tooltipFormatter={(v) => `${v} dB`}
          />
        </div>
      )}
    </>
  );
};

/**
 * Microphone choices: bitrate, stereo or mono, and the three processing
 * switches from Settings → Developer. Read when joining a call.
 */
const MicrophoneSection: FC = () => {
  const server = serverAudio();
  const [bitrateChoice] = useSetting(audioBitrateSetting);
  const [stereoChoice] = useSetting(audioStereoSetting);
  const [echo, setEcho] = useSetting(echoCancellationSetting);
  const [noise, setNoise] = useSetting(noiseSuppressionSetting);
  const [gain, setGain] = useSetting(autoGainControlSetting);
  const [swap] = useSetting(audioSwapChannelsSetting);
  const [sendLeft] = useSetting(audioSendLeftSetting);
  const [sendRight] = useSetting(audioSendRightSetting);
  const [showHelp] = useSetting(qualityMenuHelpSetting);

  const bitrate = bitrateChoice ?? server.bitrate;
  const stereo = stereoChoice ?? server.stereo;
  // Follows the thumb while dragging; saved when it's let go.
  const [dragStep, setDragStep] = useState<number | null>(null);
  const step = dragStep ?? nearestStep(bitrate);
  const shown = dragStep === null ? bitrate : BITRATES[step];

  const commit = (i: number): void => {
    setDragStep(null);
    const value = BITRATES[i];
    audioBitrateSetting.setValue(
      value === BITRATES[nearestStep(server.bitrate)] ? null : value,
    );
    applyLiveQuality({ microphone: { maxBitrate: value } }).catch(
      (e: unknown) => console.warn("Couldn't change the microphone bitrate", e),
    );
  };
  const setStereo = (value: boolean): void =>
    audioStereoSetting.setValue(value === server.stereo ? null : value);

  const mark = (isDefault: boolean): string =>
    isDefault ? " (Server default)" : "";
  const toggle = (
    label: string,
    checked: boolean,
    set: (v: boolean) => void,
  ): ReactElement => (
    <ToggleMenuItem
      label={label}
      checked={checked}
      onSelect={(e) => {
        e.preventDefault();
        set(!checked);
        applyLiveQuality({
          microphone: {
            processing: {
              echoCancellation: echoCancellationSetting.getValue(),
              noiseSuppression: noiseSuppressionSetting.getValue(),
              autoGainControl: autoGainControlSetting.getValue(),
              ...(stereo && { channelCount: 2 }),
            },
          },
        }).catch((e: unknown) =>
          console.warn("Couldn't restart the microphone", e),
        );
      }}
    />
  );

  return (
    <MenuScrollSection title="Microphone">
      <div
        className={ownStyles.sliderRow}
        // Keep arrow keys and drags on the slider instead of moving through the menu.
        onKeyDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className={ownStyles.sliderLabel}>
          <span>Bitrate</span>
          <span>
            {kbps(shown)}
            {mark(BITRATES[step] === BITRATES[nearestStep(server.bitrate)])}
          </span>
        </div>
        <Slider
          label="Microphone bitrate"
          value={step}
          min={0}
          max={BITRATES.length - 1}
          step={1}
          onValueChange={setDragStep}
          onValueCommit={commit}
          tooltipFormatter={(i) => kbps(BITRATES[i])}
        />
      </div>
      {[true, false].map((isStereo) => (
        <MenuItem
          as="div"
          hideChevron
          key={isStereo ? "stereo" : "mono"}
          label={
            (isStereo ? "Stereo" : "Mono") + mark(isStereo === server.stereo)
          }
          role="menuitemradio"
          aria-checked={stereo === isStereo}
          Icon={
            <span inert>
              <RadioInput
                checked={stereo === isStereo}
                onChange={(): void => {}}
              />
            </span>
          }
          onSelect={(e) => {
            e.preventDefault();
            setStereo(isStereo);
          }}
        />
      ))}
      {stereo && (
        <ToggleMenuItem
          label="Swap left/right"
          checked={swap}
          onSelect={(e) => {
            e.preventDefault();
            primeInputMeter();
            audioSwapChannelsSetting.setValue(!swap);
            applyChannels();
          }}
        />
      )}
      {stereo &&
        (
          [
            ["Send left channel", sendLeft, sendRight, audioSendLeftSetting],
            ["Send right channel", sendRight, sendLeft, audioSendRightSetting],
          ] as const
        ).map(([label, on, otherOn, setting]) => (
          <ToggleMenuItem
            key={label}
            label={label}
            checked={on}
            // Switching both off would just mute you: the last one stays on.
            disabled={on && !otherOn}
            onSelect={(e) => {
              e.preventDefault();
              if (on && !otherOn) return;
              primeInputMeter();
              setting.setValue(!on);
              applyChannels();
            }}
          />
        ))}
      {toggle("Echo cancellation", echo, setEcho)}
      {toggle("Noise suppression", noise, setNoise)}
      {toggle("Automatic gain control", gain, setGain)}
      <InputSensitivity />
      <Crunch />
      {stereo && echo && (
        <MenuItem
          as="div"
          hideChevron
          disabled
          label="Stereo needs echo cancellation off (use headphones)."
          onSelect={(e) => e.preventDefault()}
        />
      )}
      {showHelp && (
        <MenuItem
          as="div"
          hideChevron
          disabled
          label="Bitrate and switches apply straight away (switches briefly restart your mic). Stereo/Mono applies the next time you join."
          onSelect={(e) => e.preventDefault()}
        />
      )}
    </MenuScrollSection>
  );
};

/** The menu itself, around whatever trigger it is given. */
const QualityMenu: FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sharing: boolean;
  trigger: ReactNode;
}> = ({ open, onOpenChange, sharing, trigger }) => {
  const rootElement = useRootElement();
  const [picks, defaults, pick] = useQualityPicks();
  const [showHelp] = useSetting(qualityMenuHelpSetting);
  const [hideOwnStream, setHideOwnStream] = useSetting(hideOwnStreamSetting);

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
            <RadioInput
              checked={picks[field] === id}
              onChange={(): void => {}}
            />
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
      title="Quality"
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
        <MicrophoneSection />
        <MenuScrollSection title="Your stream">
          <ToggleMenuItem
            label="Show my own stream"
            checked={!hideOwnStream}
            onSelect={(e) => {
              e.preventDefault();
              setHideOwnStream(!hideOwnStream);
            }}
          />
          {showHelp && (
            <MenuItem
              as="div"
              hideChevron
              disabled
              label="Only changes what you see. Everyone else can still watch your stream."
              onSelect={(e) => e.preventDefault()}
            />
          )}
        </MenuScrollSection>
        <MenuScrollSection title="Screen share resolution">
          {items(
            "resolution",
            withDefault(
              RESOLUTIONS,
              defaults.resolution,
              (id) => `${id.split("x")[1]}p`,
            ),
          )}
        </MenuScrollSection>
        <MenuScrollSection title="Screen share frame rate">
          {items(
            "framerate",
            withDefault(FRAMERATES, defaults.framerate, (id) => `${id} fps`),
          )}
        </MenuScrollSection>
        <MenuScrollSection title="Screen share codec">
          {items(
            "codec",
            withDefault(CODECS, defaults.codec, (id) => id.toUpperCase()),
          )}
        </MenuScrollSection>
        {showHelp && (
          <MenuItem
            as="div"
            hideChevron
            disabled
            label={
              sharing
                ? "Resolution and frame rate apply straight away. Codec applies the next time you start sharing."
                : "Screen share choices apply when you start sharing."
            }
            onSelect={(e) => e.preventDefault()}
          />
        )}
        <ClipsSection />
        <CheckboxMenuItem
          label="Show explanations"
          checked={showHelp}
          onSelect={(e) => {
            e.preventDefault();
            qualityMenuHelpSetting.setValue(!showHelp);
          }}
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
            aria-label="Quality"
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
export const ScreenShareQualityOverlay: FC<{
  sharing: boolean;
  /** Other buttons for the same corner (the Soundboard), shown first. */
  before?: ReactNode;
}> = ({ sharing, before }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const openMenu = (open: boolean): void => {
    // Opening the menu is a click, which lets the level meter's audio start.
    if (open) primeInputMeter();
    setMenuOpen(open);
  };
  // Input sensitivity runs for as long as the call view is shown.
  useEffect(() => startInputSensitivity(), []);
  // Keeps the channel switches on the microphone as it is (re)published.
  useEffect(() => {
    const timer = setInterval(applyChannels, 1000);
    return (): void => clearInterval(timer);
  }, []);
  return (
    <div className={ownStyles.overlay}>
      {before}
      <QualityMenu
        open={menuOpen}
        onOpenChange={openMenu}
        sharing={sharing}
        trigger={
          <Button
            kind="secondary"
            size="md"
            Icon={menuOpen ? ChevronUpIcon : ChevronDownIcon}
            className={ownStyles.overlayButton}
            data-testid="screenshare_quality_overlay"
          >
            Quality
          </Button>
        }
      />
    </div>
  );
};
