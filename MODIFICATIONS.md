# Modifications in this fork

This is a modified version of [Element Call](https://github.com/element-hq/element-call), based on the
official **v0.29.0** release. It is licensed under the same terms as the original (AGPL-3.0-only, see LICENSE-AGPL-3.0).

Changed on 22 December 2026. Every change is opt-in via `config.json`. Without the new options, it behaves like
the official release.

| File                                                   | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| src/config/ConfigOptions.ts                            | The app's copy of the same options (for type checking)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| sdk/src/config.ts                                      | New options `media_quality.audio` (`max_bitrate`, `stereo`, `dtx`) and `media_quality.simulcast`                                                                                                                                                                                                                                                                                                                                                                                   |
| sdk/src/media-backend/livekit/livekitOptions.ts        | Uses those options for the audio preset, stereo, DTX and simulcast                                                                                                                                                                                                                                                                                                                                                                                                                 |
| sdk/src/media-api.ts                                   | Microphone capture settings can include `channelCount`                                                                                                                                                                                                                                                                                                                                                                                                                             |
| src/room/InCallView.tsx                                | Captures the microphone in stereo when `media_quality.audio.stereo` is on; shows the Quality button in the top corner of the call; reads the screen share settings each time a share starts (officially they're read once, when joining)                                                                                                                                                                                                                                           |
| src/components/ScreenShareQualityMenu.module.css (new) | Position of that button, and the bitrate slider                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| src/config/effectiveMediaQuality.ts (new)              | config.json's media quality with this browser's microphone choices on top                                                                                                                                                                                                                                                                                                                                                                                                          |
| src/settings/settings.ts                               | Two per-browser settings: microphone bitrate and stereo (null = config.json decides)                                                                                                                                                                                                                                                                                                                                                                                               |
| sdk/src/media-backend/livekit/liveQuality.ts (new)     | A LiveKit audio processor that swaps the microphone's left and right channels (for upside-down stereo mics) and can silence either channel; it also mixes soundboard sounds into the microphone (playIntoMicrophone) before the channel switches, and applies an optional Crunch bit-crusher (setMicrophoneCrunch). Changes the running screen share (resolution, frame rate, bitrate) and microphone (bitrate; processing switches via a quick mic restart) without rejoining     |
| sdk/src/media-backend/livekit/Publisher.ts             | Registers its room for those live changes                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| sdk/index.ts                                           | Exports applyLiveQuality, getLiveMicrophone and setMicrophoneChannelSwap                                                                                                                                                                                                                                                                                                                                                                                                           |
| src/audio/inputSensitivity.ts (new)                    | Discord-style input sensitivity (noise gate): only sends the mic while it is louder than a threshold, with a short hold; never touches a muted mic                                                                                                                                                                                                                                                                                                                                 |
| src/components/Soundboard.tsx (new)                    | A Soundboard button next to Quality: play shared sounds into your microphone (so everyone hears them, whatever app they use), search by name, upload (5 s / 1 MB each; several at once, chosen or dropped on the button, with a private preview) and delete your own. Talks to a small storage service at /api/soundboard, proving who you are with a Matrix OpenID token                                                                                                          |
| src/useLocalMedia.ts                                   | Uses the effective media quality (with the microphone choices)                                                                                                                                                                                                                                                                                                                                                                                                                     |
| src/components/ScreenShareQualityMenu.tsx (new)        | A "Quality" button in the top corner of the call (microphone bitrate slider 8–510 kbps, stereo/mono, echo cancellation, noise suppression, automatic gain control; screen share resolution, frame rate, codec) (visible even when the host app, like Cinny, hides the control bar), and a ⌄ menu next to the screen share button: resolution, frame rate and codec. Writes the same settings as Settings → Developer → Advanced screen share; "Server default" follows config.json |
| src/components/CallFooter.tsx                          | Uses that menu in place of the plain screen share button                                                                                                                                                                                                                                                                                                                                                                                                                           |
| src/settings/PreferencesSettingsTab.tsx                | Shows a link to this source code when built with `VITE_SOURCE_URL`                                                                                                                                                                                                                                                                                                                                                                                                                 |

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

## Louder people (22 Dec 2026)

The existing volume slider in a person's tile menu goes up to 300%, yellow above 100% and red
above 200% (`src/tile/GridTile.tsx`, `src/tile/GridTile.module.css`, `src/Slider.module.css`).
Above 100% that person's audio is amplified with Web Audio and handed back to the same audio
element (`sdk/src/media-backend/livekit/volumeBoost.ts`, used by `LivekitMediaTrack.ts`), so
muting and output device selection keep working. At 100% or below playback is unchanged.
The screen share volume slider is not changed.

## Clips (27 Dec 2026)

A "Clip" button in the top corner of the call while someone is streaming. It saves the last minute of
the stream, with its sound and everyone's voices, as an MP4 on your own computer. Nothing is uploaded.

- On by default (setting `clips-enabled`); the switch is in the Quality menu. With several streams,
  the Quality menu also has a choice of which one to keep. Chrome and Edge only.
- Everyone in the call sees "Clips on" while somebody keeps the last minute (LiveKit data messages on
  the topic `uk.panzermaus.clips`; other apps don't show it).
- Muted microphones, and people whose volume you have set to 0, are not in your clip.
- `src/clips/`: `clipRecorder.ts` mixes the sound and follows the call, `clipWorker.ts` compresses to
  H.264 (up to 1080p, 10 Mbps) and AAC in a worker, `clipBuffer.ts` keeps the last minute in memory,
  and `mp4.ts` writes the file. The button and menu are in `src/components/Clips.tsx`.
- `sdk/src/media-backend/livekit/clipSources.ts` lists the call's tracks for the recorder and
  sends/receives the notice (used by `LivekitMediaTrack.ts` and `liveQuality.ts`).

## Several streams at once (28 Dec 2026)

When two or more people share their screens, all the streams show together, as large as they fit
(`src/tile/SpotlightTile.tsx`, `src/tile/SpotlightTile.module.css`, `src/tile/streamGrid.ts`). Each has its
own volume button and a "Show only this stream" button, which goes back to one at a time, with the arrows.
"Show all streams" brings them all back. Phones start with one at a time. A stream that isn't on screen is
paused, as before, so showing all of them downloads more.

## Two monitors, and hiding your own stream (28 Dec 2026)

- "Add screen", in the top corner while you share a screen, asks for another one and sends it as a second
  stream (`src/components/SecondScreenButton.tsx`, `sdk/src/media-backend/livekit/secondScreen.ts`). Each has
  the full quality settings, so two need twice the upload. Sound is sent once, with whichever screen had it
  first. "Stop 2nd screen" stops the one added last; the normal share button stops both (`Publisher.ts`).
  Not offered on phones.
- A member can now have several screen shares, by position (`WrappedUserMediaViewModel.ts`,
  `MemberMediaViewModel.ts`, `sdk/src/utils/tracks.ts`). Other apps, and older versions of this one, show
  only one of the two.
- "Show my own stream" in the Quality menu, and a button on your own stream, take it out of what you see
  (setting `hide-own-stream`). "Show my stream" in the top corner brings it back while you share. Others still get it, and it can still be clipped.

## Calls always close (31 Dec 2026)

Leaving waits for the leaving sound at most 4 seconds (`src/room/CallView.tsx`). A browser that had paused the
sound never finished it, so the call stayed on screen.

## Intro sounds (1 Jan 2027)

- When you join, the soundboard sound you chose as your intro plays to everyone, like any other sound
  (`playIntro` in `src/components/Soundboard.tsx`). The choice comes from `/api/soundboard/intro` and is made in
  Cinny's settings, not in the call. It plays 2 seconds after your microphone starts being sent, so the others can
  hear it. Joining muted, it waits for you to unmute, for up to 30 seconds after joining.
- The input sensitivity gate stays open while one of your sounds plays; before, it could cut sounds off while you
  weren't talking (`isSoundPlaying` in `liveQuality.ts`).
