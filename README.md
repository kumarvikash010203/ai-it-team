<p align="center"><img src="docs/hero.png" alt="AI IT Team: a whole AI team on your desktop" width="100%"></p>

<p align="center">
  <a href="https://github.com/kumarvikash010203/ai-it-team/releases/latest"><b>Download for macOS / Windows</b></a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#get-a-gemini-api-key">Get a free Gemini key</a> ·
  <a href="#run-from-source">Run from source</a>
</p>

# AI IT Team

A desktop app (macOS and Windows) where a team of AI specialists does real work for your organisation: graphic designer, web developer, app developer, content writer, HR manager, marketing, project manager, QA tester, data analyst and IT support. It runs on **your own Google Gemini API key**; there is no server and no account.

Every organisation fills in its own profile (name, address, website…) in Settings, so the same app works for a university, a school, a company or an NGO.

## See it work

![Demo: a poster, a website with tests and an offer letter, made by different roles](docs/demo.gif)

<sub>Sample data. Longer, sharper version: [docs/demo.mp4](docs/demo.mp4)</sub>

## Features

- **Chat with specialist roles**, each with its own instructions (`roles/*.json`). Add your own roles as JSON files.
- **Files land in your project folder**: code projects, websites (with in-app preview), Markdown documents, CSV, SVG posters.
- **Designs that open in CorelDRAW / Illustrator / Inkscape**: SVG with millimetre page size and named layer groups, plus an automatic PDF. In CorelDRAW use *File › Import*, then *Save As › CDR*. (No AI can drive CorelDRAW itself.)
- **Word and PDF export** of any Markdown document, with your letterhead image and footer. HR and Content Writer create `.docx` and `.pdf` automatically.
- **Undo**: before a role changes a file, the old copy is kept in `<project>/.ai-it-team/versions/`. Each reply has an *Undo file changes* button (new files go to the Trash / Recycle Bin). Changes made by terminal commands are not covered.
- **Attachments**: PDF, images, audio/video, ZIP (extracted into the project), code and text files — via the paperclip or drag-and-drop.
- **Terminal (agent mode)**: roles can run commands in the project folder. Routine commands (`ls`, `cat`, `node`, `npm install/run/test/build`, `git status/add/commit`, `flutter/dart build`…) run automatically; anything that can delete, use the network, `sudo`, `docker`, `pip install`, `npx`, `git push` or touch paths outside the project asks for **Allow / Deny** first. Rules: `src/agent.js`.
- **Model picker** listing the Gemini models your key can use, with a green dot (working) or red dot (busy, retired, no quota, daily/minute limit — with the retry time). If a model is busy, the app falls back to another working one and shows which model answered.
- **Memory, Rules & Skills**, stored locally: facts the roles should remember, rules they must always follow, and reusable skills (Markdown files) they load when a job needs them.
- **Chat history like Claude**: conversations grouped by project folder in the sidebar; reopen any chat and continue.
- **Organisation profile** used by every role; when empty, roles write placeholders such as `[Organisation Name]` instead of inventing details.

## Screenshots

| Graphic designer: CorelDRAW-ready poster | Web developer: code, tests and terminal |
|---|---|
| ![Designer](docs/screens/chat-designer.png) | ![Web developer](docs/screens/chat-webdev.png) |
| **Asks before risky commands** | **HR letters as Word + PDF** |
| ![Approval](docs/screens/approval.png) | ![HR](docs/screens/chat-hr.png) |
| **Model picker with live status** | **Memory, rules and skills** |
| ![Models](docs/screens/models.png) | ![Memory](docs/screens/memory.png) |
| **Organisation profile** | **Reusable skills** |
| ![Settings](docs/screens/settings.png) | ![Skills](docs/screens/skills.png) |

## Get a Gemini API key

1. Open <https://aistudio.google.com/apikey> and create a key (it is free to start).
2. In the app: **Settings › Gemini API key › Save & verify**. The key is checked with Google, then stored encrypted with the operating system's secure storage (macOS Keychain / Windows DPAPI). It is only ever sent to `generativelanguage.googleapis.com`.

Notes:
- A Google One / **Google AI Pro subscription is not API credit**. The API has its own free tier with per-minute and per-day limits per model; some models (Pro, image models) need billing enabled on the AI Studio project.
- AI image generation is **off by default** for this reason; turn it on in Settings after enabling billing.
- Never commit your key. This repository contains no keys.

## Privacy

- No telemetry, no backend. Settings, memory, rules, skills, chats and file versions stay on your computer.
- When a role works, your message, the attachments you choose, your organisation profile and the relevant memory/rules/skill text are sent to Google's Gemini API, under Google's API terms.

| What | Where |
|---|---|
| Settings, all-projects memory/rules/skills, recent projects | macOS: `~/Library/Application Support/AI IT Team/` · Windows: `%APPDATA%\AI IT Team\` |
| Project memory/rules, chats, versions, log | `<project>/.ai-it-team/` |
| Attachments you sent | `<project>/attachments/` |

## Run from source

Requires Node.js 20+.

```bash
npm install
npm start
```

If the Electron binary was not downloaded (newer npm versions skip install scripts): `node node_modules/electron/install.js`.

## Build installers

```bash
npm run dist:mac   # dist/AI IT Team-<version>-universal.dmg (Intel + Apple Silicon)
npm run dist:win   # dist/AI-IT-Team-Setup-<version>.exe (x64, NSIS)
```

The Windows installer can be built on a Mac. Builds are not code-signed: on macOS right-click the app › **Open** the first time; on Windows choose **More info › Run anyway**. For signed builds add your Apple Developer ID / Windows certificate to electron-builder's config.

## Project layout

```
src/main.js        Electron main process: settings, IPC, agent loop, file saving, PDF printing
src/gemini.js      Gemini REST client, system prompt, quota/error handling, model health check
src/agent.js       attachments (zip/pdf/images/text) and terminal command safety rules
src/brain.js       memory, rules, skills, chats, recent projects (local files)
src/versions.js    backups and undo
src/exporter.js    Markdown -> Word (.docx) and PDF
src/showcase.js    sample data for README screenshots (developer only)
docs/              screenshots, demo GIF/MP4, banner
src/renderer/      UI (HTML/CSS/JS, Lucide icons)
roles/             built-in roles (JSON)
skills/            built-in skills (Markdown)
```

## Developer self-check

```bash
AIIT_SMOKE_OUT=/tmp/aiit-check npm start
```

Starts the app with a throw-away settings folder, saves screenshots of the main screens, checks path safety and SVG→PDF, writes `report.json`, then quits. It does not call the Gemini API.

```bash
AIIT_SHOWCASE_OUT=/tmp/aiit-showcase npm start
```

Fills the app with fictional sample data and saves the README screenshots (`screens/`) and demo frames (`frames/`, turn into a GIF/MP4 with ffmpeg). No API calls.

## Credits

Icons: [Lucide](https://lucide.dev) (ISC). Built with Electron, [docx](https://github.com/dolanmiu/docx), [marked](https://github.com/markedjs/marked) and [adm-zip](https://github.com/cthackers/adm-zip).
