# App Marketing Automation

Turns an app's GitHub repository into Google App Campaign image prompts, Hindi campaign videos and daily Instagram Reels.

**Status:** only Stage 1 (project foundation) is built. It does not generate or publish anything yet. See [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md).

## Setup

You need Node.js 24 or newer. There are no packages to install.

```
npm run setup
npm run health
npm test
```

- `setup` creates the output folders and local database. It is safe to run again.
- `health` shows what works and which tools later stages still need. Warnings are fine; failures are not.

## Settings

Defaults are in `configuration/default.json`. Put your own changes in `configuration/local.json`, which Git ignores:

```json
{ "instagram": { "publishTime": "20:15" } }
```

`cost.freeOnly` is on, so choosing a provider that can charge money is an error. `instagram.autoPublish` is off.

## This repository is public

Generated content, app source, the database and `.env` are ignored by Git. Keep API keys in `.env` locally and in GitHub Actions secrets in the cloud. Never commit them.

More detail: [documentation/ARCHITECTURE.md](documentation/ARCHITECTURE.md)
