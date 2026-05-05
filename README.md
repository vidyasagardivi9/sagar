# Closer Coach

Real-time AI sales call coaching as a transparent desktop overlay. Listens to a live call, transcribes both sides, and tells the closer the next best line — drawing on SPIN, Sandler, Challenger, PAS, STAR, Cialdini, Chris Voss, and Russell Brunson's Perfect Webinar.

**Invisible to screen share.** Uses native OS APIs (Windows `WDA_EXCLUDEFROMCAPTURE`, macOS `NSWindowSharingNone`) so when the closer shares their screen on Zoom / Meet / Teams, the prospect sees nothing.

Cross-platform Electron app — Mac (Apple Silicon + Intel) and Windows.

---

## What's in this scaffold

```
electron/
  main.js              transparent overlay + control window, hotkeys, content protection
  preload.js           locked-down bridge for the overlay window
src/
  login.html           sign in / create account
  dashboard.html       API keys, script upload, start/stop call, live transcript
  overlay.html         the transparent always-on-top coaching display
  services/
    frameworks.js      the sales-framework system prompt (cached)
    claude.js          Anthropic client w/ prompt caching
    transcription.js   Deepgram streaming WebSocket + audio mixing
    auth.js            local auth (scrypt hash in electron-store)
  renderer/
    dashboard.js       call orchestration: STT -> Claude -> overlay
    overlay.js         renders coaching events
  styles/app.css
build/entitlements.mac.plist   mic + network entitlements for notarized mac builds
```

## Setup

```bash
npm install
npm start
```

On first launch:

1. Create an account on the login screen (stored locally — swap to Supabase/Auth0 later).
2. Paste your **Anthropic API key** and **Deepgram API key** into the dashboard.
3. (Optional) Paste a product/offer summary, and upload a script or training PDF.
4. Hit **Start listening**, then in the OS picker, share the **Zoom/Meet/Teams window with audio enabled**.
5. The transparent overlay appears top-right and updates in real time.

## Where to plug in your API keys

You said you'll add them later. Two ways:

- **Through the UI** — dashboard → "API keys" card. They're persisted via `electron-store`.
- **Programmatically** — drop a `.env` style preload, or pre-populate `electron-store` keys `keys.anthropic` and `keys.deepgram`.

## Hotkeys

| Combo | Action |
|---|---|
| `Cmd/Ctrl + Shift + Space` | Show/hide overlay |
| `Cmd/Ctrl + Shift + L` | Toggle click-through (overlay stops stealing clicks) |
| `Cmd/Ctrl + Shift + K` | Bring up control panel |
| `Cmd/Ctrl + Shift + ↑ / ↓` | Adjust overlay opacity |

## Why these specific choices

- **Electron, not browser extension.** Browsers can't hide windows from screen capture — only native OS APIs can. Electron exposes both via `BrowserWindow.setContentProtection(true)`.
- **Deepgram, not Whisper.** Whisper isn't truly streaming; first-word latency is multi-second. Deepgram nova-2 averages ~300ms. The transcription module is provider-agnostic — swap to AssemblyAI by replacing `buildSocketUrl()` and the message parser.
- **Prompt caching on the system prompt.** The frameworks block (`src/services/frameworks.js`) is large by design. With `cache_control: { type: 'ephemeral' }` it's billed once and re-used on every turn — keeps per-suggestion latency and cost low.
- **Two windows, two security postures.** The overlay window is locked down (`contextIsolation: true`) and only renders pre-validated events. The control window has Node access because it runs the SDKs — keeping API keys out of the overlay's process surface.

## Packaging

```bash
npm run dist:mac     # .dmg for Intel + Apple Silicon
npm run dist:win     # NSIS installer
npm run dist         # both
```

For a notarized Mac build you'll need an Apple Developer cert + `electron-builder` notarize config — beyond scaffold scope.

## Known scaffold limitations

- **Speaker labels are heuristic.** Deepgram diarization assigns `S0`, `S1`, … and we map the first speaker we hear to "closer". On a call where the prospect speaks first, swap them in the dashboard (TODO).
- **System audio capture on macOS** requires the user to share a window/tab with "Share audio" enabled — there is no system-wide loopback without a kernel extension (BlackHole, Loopback, etc.). On Windows, `getDisplayMedia` with audio works for tab/window/system audio out of the box.
- **`ScriptProcessorNode` is deprecated.** It works everywhere today but should be migrated to `AudioWorklet` before shipping.
- **Local auth only.** Move to Supabase/Auth0 for multi-user.
- **No call recording / no analytics.** By design — privacy first. Add opt-in if needed.

## Adapting the frameworks

The full framework playbook lives in `src/services/frameworks.js`. Edit that file to:
- Add your own objection-handling reframes
- Add proprietary closes / pricing scripts
- Tighten the JSON output contract
- Switch language (the contract works in any language — change "spoken English" rule)

## Branch

This scaffold lives on `claude/sales-call-coaching-app-gUGXp`.
