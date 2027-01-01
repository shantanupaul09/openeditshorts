# OpenEditShorts

A desktop video editor you can talk to. Built with Tauri, React and FFmpeg.

## Run it

You need Node, Rust and, on a Mac, the Xcode command line tools.

```bash
npm install
npm run tauri dev
```

`npm run tauri build` makes an installable app. `npm test` runs every test.

## Connect an AI

Open the settings from the top of the chat panel.

- **Claude Code** or **Codex**: uses the sign-in those command-line tools already have. Sign in with `claude` or `codex login` first. OpenEditShorts never reads the sign-in itself.
- **Claude, OpenAI, Gemini or an OpenAI-compatible server**: uses your API key, which is stored in the system keychain.

The AI gets your request, the timeline, file names and any transcript. It does not get your video files or their locations.

## Shortcuts

| Key | Action |
| --- | --- |
| Space | Play or pause |
| C, V | Cut tool, select tool |
| S | Split at the playhead |
| Q, W | Remove everything before or after the playhead in the clip |
| Delete | Delete the selection |
| ⌘D, ⌘Z, ⇧⌘Z | Duplicate, undo, redo |
| ⌘O, ⌘S | Open, save |

## Where things are

- `src/project.ts`: the timeline and every edit. `src/ai.ts`: the edits the AI may make.
- `src/Preview.tsx` and `src-tauri/src/export.rs` draw the same picture, one on screen and one with FFmpeg. Change them together.
- `src/Keyed.tsx`: live green screen. `src/graphics.ts`: runs AI-written motion graphics in a sandbox.
- `src-tauri/icons/icon.svg` is the logo. After changing it, run `npx tauri icon src-tauri/icons/icon.svg`.
- Reversed clips and freeze frames are saved in the app's data folder, under `Made clips`. Projects need them.

## Before you share the app with other people

- The bundled FFmpeg is built with `--enable-gpl --enable-nonfree`, so it must not be redistributed. Swap in an LGPL or GPL build in `scripts/prepare-tools.mjs`.
- Use API keys for other people. Claude Code and Codex sign-ins are for your own use.
- Sign and notarize the Mac app, or macOS will refuse to open it.

Motion graphics recipes come from [OpenMotion](https://github.com/nexu-io/openmotion) (Apache 2.0). See `third_party/openmotion`.
