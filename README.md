# App Marketing Automation

Turns an app's GitHub repository into Google App Campaign image prompts, Hindi campaign videos and daily Instagram Reels.

**Status:** Stages 1–3 are built: the foundation, the GitHub connection and app analysis. It does not generate or publish anything yet. See [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md).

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

## Settings

Defaults are in `configuration/default.json`. Put your own changes in `configuration/local.json`, which Git ignores:

```json
{ "instagram": { "publishTime": "20:15" } }
```

`cost.freeOnly` is on, so choosing a provider that can charge money is an error. `instagram.autoPublish` is off.

## This repository is public

Generated content, app source, the database and `.env` are ignored by Git. Keep API keys in `.env` locally and in GitHub Actions secrets in the cloud. Never commit them.

More detail: [documentation/ARCHITECTURE.md](documentation/ARCHITECTURE.md)
