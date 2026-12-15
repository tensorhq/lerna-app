# Lerna

A local AI tutor with a margin: highlight any passage in a lesson and ask a side question without derailing the main lesson.

## Run

Requires [Claude Code](https://claude.com/claude-code) installed and logged in.

```
npm install
npm run dev
```

Open http://127.0.0.1:3000.

- Data lives in `~/.lerna` (override with `LERNA_HOME`).
- It uses your Claude subscription through headless Claude Code. No API key is needed, and `ANTHROPIC_API_KEY` is ignored.
- Your personal plugins, hooks and CLAUDE.md are not loaded.

### Where Claude runs

**Settings** (top right on the home page) → **Claude runs on**: **This computer** (the default) or **An SSH host**, a server with Claude Code installed and logged in, named as in `~/.ssh/config` or as `user@host[:port]`. Lerna uses your SSH key or agent and never asks for a password. Your lessons, notes and books always stay on this computer; only the Claude calls go to the server.

### Code folders

A lesson can attach code folders (when starting it, or from the book menu, the book name in the lesson header), so Lerna can ground the lesson in real code:

- **Read-only by default.** Lerna and side questions may read, search and list files inside the attached folders, and nothing else on the machine.
- **"Claude can edit files here"** (per folder) lets the lesson *and* its side questions create and change files, only inside that folder. Claude never deletes files and never runs commands. Changed files are listed under the reply ("Changed: …").
- **Secrets stay closed**, even inside an attached folder: `.env*`, keys and certificates (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`), `.ssh/`, `.aws/`, `.netrc`, `.npmrc`, `.pypirc`, `.pgpass`, `*credentials*`, `*.tfstate*` and `.git/config` can't be read or edited; `.git/`, shell startup files and `Library/LaunchAgents/` can't be edited.
- **Folders must exist on the machine where Claude runs**: this computer, or the SSH host. A folder checked on one machine isn't given to Claude after switching to the other; it shows as *unavailable* until you save the folder list again (which checks it where Claude runs now) or remove it.
- **Keep editable folders under git**, so you can review Claude's changes with `git diff` and undo them.
- **Nesting limit:** a read-only folder inside an editable one stays read-only, but not in one three-level layout: editable `/a`, read-only `/a/b`, and editable `/a/b/c`. There `/a/b` is editable too, because Claude Code's permission rules can't express it. Avoid that layout.
- Folders that are too broad are refused: `/`, your home folder and the folders above it (such as `/Users`), and `/System/Volumes/Data` (macOS's data volume, which is home by another path).

### Running code

Python blocks in a reply get a **Run** button. Code runs where Claude runs: this computer, or the SSH host. It runs only when you press Run (or Run earlier blocks). Outputs and your edits to blocks are saved with the lesson; anything your code writes lands in the folder it runs in.

- **uv is the one requirement**, on whichever machine runs the code: `curl -LsSf https://astral.sh/uv/install.sh | sh`. Lerna checks it on the first Run and in Settings → Test connection.
- **Where environments live:** `~/.lerna/lessons/<id>` (or `~/.lerna-remote/<install-id>/lessons/<id>` on the SSH host), one per lesson. With an editable code folder attached, the environment lives in the first one instead: Lerna creates `.venv`, `pyproject.toml` and `uv.lock` there (Reset removes only what Lerna created; add `.venv` to `.gitignore`). If that folder already has a `pyproject.toml`, it is never modified: the lesson's own environment links it editable, and code runs in the folder.
- **Imports install automatically.** A package a block imports is added with `uv add` before the run, and `torch`, `numpy` and friends are set up when a block uses them. Names that aren't valid package names are refused. A look-alike name can pull in the wrong package, so skim what a lesson installs ("set up ... for you" under the output).
- **Environment panel:** lists the installed packages and their versions; **Reset** deletes `.venv` (and the managed `pyproject.toml` and `uv.lock`) to start clean.
- **Stop, Restart, timeout:** Stop interrupts a running block; Restart session starts a fresh Python process (variables are cleared). Runs stop after 10 minutes.
- **Runs are not sandboxed.** Code runs as you, like a terminal: it can read and change anything you can. Read it before you press Run.

### PDF export

**Export PDF** on a book page compiles the book with [Tectonic](https://tectonic-typesetting.github.io). In dev mode it uses `tectonic` from your PATH (or `LERNA_TECTONIC`):

```
brew install tectonic
```

The first export downloads LaTeX packages, so it needs a network connection and can take a few minutes; they're cached afterwards. The `.tex` and PDF are written to `~/.lerna/books/<book>/`.

## Desktop app (macOS)

### Install

1. Install [Claude Code](https://claude.com/claude-code) and log in once: run `claude` in a terminal. Lerna
   runs your lessons through it, on your Claude subscription.
2. [Download Lerna](https://github.com/tensorhq/lerna-app/releases/latest/download/Lerna-mac-arm64.dmg), open `Lerna-mac-arm64.dmg` and drag **Lerna** to **Applications**. The app is signed and notarized,
   so it opens like any other Mac app.

At launch Lerna checks that Claude Code is installed and logged in. If it isn't, a setup screen says how to
fix it and has a Retry button.

- **Your data** is in `~/.lerna`: the same lessons, books and PDFs as the dev server. Only one Lerna runs
  at a time: if `npm run dev` is already using `~/.lerna`, the app says "Lerna is already running".
- **PDF links**: section links in an exported book PDF (`lerna://lesson/…`) open that lesson and step in the app.
- **Tectonic** for PDF export ships inside the app. The first export downloads LaTeX packages (network
  needed, a few minutes; cached afterwards).
- Window size and position are kept in `~/Library/Application Support/Lerna/settings.json`.

### Build the app

```
npm run desktop:build   # next build → desktop/build.mjs → fetch Tectonic → electron-builder
npm run desktop:smoke   # launches the packaged app with a temp LERNA_HOME, waits for /api/health
```

The `.dmg` lands in `desktop/release/` (`desktop/release/Lerna-mac-arm64.dmg`). It is built
for the machine's architecture; for an Intel build, run it on an Intel Mac. `npm run desktop:dev` runs the app
from source without packaging.

With a "Developer ID Application" certificate in your keychain the app is signed with it automatically.
`npm run desktop:release` also notarizes it (using a `xcrun notarytool store-credentials` profile named
`lerna-notary`, or the one in `APPLE_KEYCHAIN_PROFILE`) and then checks the result with
`desktop/verify-signature.mjs`. Without a certificate the build is unsigned, which is fine for your own Mac.

## Test

```
npm test
```

On-track eval (calls the real `claude` CLI, uses a temp `LERNA_HOME`; a handful of turns):

```
npx tsx scripts/eval-on-track.ts
```

## Website

The page at [lerna.tensorhq.us](https://lerna.tensorhq.us) lives in `site/` (plain HTML and CSS) and is published to GitHub Pages by `.github/workflows/pages.yml` on every push to `main` that changes it.

## License

[MIT](LICENSE)
