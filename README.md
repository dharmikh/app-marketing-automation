# App Marketing Automation

Turns an app's GitHub repository into Google App Campaign image prompts, Hindi campaign videos and daily Instagram Reels.

**Status:** Stages 1–5 are built: the foundation, GitHub connection, app analysis, asset extraction and screen capture. It does not generate or publish anything yet. See [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md).

## Setup

You need Node.js 24 or newer. There are no packages to install.

```
npm run setup
npm run health
npm test
```

- `setup` creates the output folders and local database. It is safe to run again.
- `health` shows what works and which tools later stages still need. Warnings are fine; failures are not.

## Connect an app

```
npm run connect -- https://github.com/owner/repo
npm run update
npm run apps
```

- `connect` downloads a local copy into `workspace/repos/`.
- `update` checks every connected app and downloads changes.
- `apps` lists connected apps.

The original repository is only ever read. Do not edit the local copy: the next update replaces it.

**Private repositories** need a token:

1. On GitHub, open Settings → Developer settings → Fine-grained tokens → Generate new token.
2. Choose *Only select repositories* and pick your app.
3. Under repository permissions, set *Contents* to *Read-only*.
4. Copy `.env.example` to `.env` and paste the token after `APP_REPO_TOKEN=`.

Classic tokens that can write to repositories are refused.

## Analyze an app

```
npm run analyze
```

Results go to `app-analysis/<owner>__<repo>/`, which Git ignores:

| File | Contents |
|---|---|
| `app-information.json` | Facts read automatically: name, package, screens, permissions, languages |
| `features.json` | Feature review, written by a person or an AI after reading the source |
| `app-features.md` | Readable report, created only if the review passes |

Every feature, warning and "do not claim" entry must quote active code from the app. If a quote is missing or the app has changed since the review, the review is rejected.

Flutter apps get a full analysis. Other apps get basic Android details only.

## Extract logo, images and colors

```
npm run assets
```

- Copies go to `app-assets/<owner>__<repo>/`: logo, icons, images, animations, sounds and font files.
- `app-analysis/<owner>__<repo>/brand-guidelines.json` lists colors, fonts and where every file came from.
- `brand-preview.html` in the same folder shows the result on one page.

To use a better logo, save it as `logo/custom-logo.png` in the app's asset folder and run the command again. It is kept on later runs. The `icons` and `branding` folders are rebuilt each time, so do not store your own files there.

Copying a file does not prove you may use it in ads. Check the rights to images and sounds first.

## Capture screenshots and screen recordings

```
npm run capture
```

This opens the installed app on a connected Android phone or emulator and follows `app-analysis/<owner>__<repo>/capture-plan.json`. Results go to `screenshots` and `screen-recordings` in the app's asset folder.

- Positions in the plan are fractions of the screen. Check them on each new phone, because layouts differ.
- The tool taps and captures only while the app is in front, and hides notification icons.
- Blank screenshots and unfinished, cut-off or jerky recordings are refused. It cannot tell whether the *right* screen was captured, so look at every file.
- To protect the data in your own copy of the app, build a separate test copy whose package name ends in `.capture` and set it as `testApp` in the plan. On a phone, only such a copy may be reset.
- Use a `note` to mark captures that show other people's content.

A real phone gives much smoother recordings than an emulator. Turn on USB debugging and Do Not Disturb first. If several devices are connected, set `CAPTURE_DEVICE`.

## Settings

Defaults are in `configuration/default.json`. Put your own changes in `configuration/local.json`, which Git ignores:

```json
{ "instagram": { "publishTime": "20:15" } }
```

`cost.freeOnly` is on, so choosing a provider that can charge money is an error. `instagram.autoPublish` is off.

## This repository is public

Generated content, app source, the database and `.env` are ignored by Git. Keep API keys in `.env` locally and in GitHub Actions secrets in the cloud. Never commit them.

More detail: [documentation/ARCHITECTURE.md](documentation/ARCHITECTURE.md)
