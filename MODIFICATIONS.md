# Modifications in this fork

This is a modified version of [Element Call](https://github.com/element-hq/element-call), based on the
official **v0.29.0** release. It is licensed under the same terms as the original (AGPL-3.0-only, see LICENSE-AGPL-3.0).

Changed on 22 December 2026. Every change is opt-in via `config.json`. Without the new options, it behaves like
the official release.

| File | Change |
|---|---|
| src/config/ConfigOptions.ts | The app's copy of the same options (for type checking) |
| sdk/src/config.ts | New options `media_quality.audio` (`max_bitrate`, `stereo`, `dtx`) and `media_quality.simulcast` |
| sdk/src/media-backend/livekit/livekitOptions.ts | Uses those options for the audio preset, stereo, DTX and simulcast |
| sdk/src/media-api.ts | Microphone capture settings can include `channelCount` |
| src/room/InCallView.tsx | Captures the microphone in stereo when `media_quality.audio.stereo` is on; shows the Quality button in the top corner of the call; reads the screen share settings each time a share starts (officially they're read once, when joining) |
| src/components/ScreenShareQualityMenu.module.css (new) | Position of that button, and the bitrate slider |
| src/config/effectiveMediaQuality.ts (new) | config.json's media quality with this browser's microphone choices on top |
| src/settings/settings.ts | Two per-browser settings: microphone bitrate and stereo (null = config.json decides) |
| sdk/src/media-backend/livekit/liveQuality.ts (new) | A LiveKit audio processor that swaps the microphone's left and right channels (for upside-down stereo mics) and can silence either channel; it also mixes soundboard sounds into the microphone (playIntoMicrophone) before the channel switches, and applies an optional Crunch bit-crusher (setMicrophoneCrunch). Changes the running screen share (resolution, frame rate, bitrate) and microphone (bitrate; processing switches via a quick mic restart) without rejoining |
| sdk/src/media-backend/livekit/Publisher.ts | Registers its room for those live changes |
| sdk/index.ts | Exports applyLiveQuality, getLiveMicrophone and setMicrophoneChannelSwap |
| src/audio/inputSensitivity.ts (new) | Discord-style input sensitivity (noise gate): only sends the mic while it is louder than a threshold, with a short hold; never touches a muted mic |
| src/components/Soundboard.tsx (new) | A Soundboard button next to Quality: play shared sounds into your microphone (so everyone hears them, whatever app they use), upload (5 s / 1 MB) and delete your own. Talks to a small storage service at /api/soundboard, proving who you are with a Matrix OpenID token |
| src/useLocalMedia.ts | Uses the effective media quality (with the microphone choices) |
| src/components/ScreenShareQualityMenu.tsx (new) | A "Quality" button in the top corner of the call (microphone bitrate slider 8–510 kbps, stereo/mono, echo cancellation, noise suppression, automatic gain control; screen share resolution, frame rate, codec) (visible even when the host app, like Cinny, hides the control bar), and a ⌄ menu next to the screen share button: resolution, frame rate and codec. Writes the same settings as Settings → Developer → Advanced screen share; "Server default" follows config.json |
| src/components/CallFooter.tsx | Uses that menu in place of the plain screen share button |
| src/settings/PreferencesSettingsTab.tsx | Shows a link to this source code when built with `VITE_SOURCE_URL` |

Example `config.json`:

```json
{
  "media_quality": {
    "audio": { "max_bitrate": 510000, "stereo": true },
    "simulcast": false
  }
}
```

Note: browsers only capture stereo from a microphone when echo cancellation is turned off
(Settings → Developer → audio processing).

## Stream volume (22 Dec 2026)

- `src/components/StreamVolume.tsx`: a "Stream volume" button in the in-call
  overlay, shown only while someone else's screen share carries audio. One
  slider and a mute item per stream, driving the screen share's existing
  volume controls (the same ones as Element Call's hover-only button on the
  stream). Each person's stream volume is remembered in the browser
  (localStorage `panzermaus-stream-volume:<user id>`).
- `src/state/CallViewModel/CallViewModel.ts`: exposes `screenShares$`.
- `src/room/InCallView.tsx`: places the button before Soundboard.
