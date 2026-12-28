# Architecture

## Built so far

| File | Job |
|---|---|
| `src/cli.ts` | Commands |
| `src/config.ts` | Settings, validation, free-only rule |
| `src/folders.ts` | Output folders |
| `src/database.ts` | SQLite database and migrations |
| `src/health.ts` | System checks |
| `src/github.ts` | Reads repository details from the GitHub API |
| `src/checkout.ts` | Downloads and updates the local copy safely |
| `src/apps.ts` | Records connected apps and detects updates |
| `src/source.ts` | Reads app files safely and ignores commented-out code |
| `src/analyze.ts` | Extracts facts from the app's source |
| `src/features.ts` | Checks the feature review against the source |
| `src/assets.ts` | Copies logo, icons, images, sounds and fonts; ignores Flutter's stock icons |
| `src/colors.ts` | Finds brand colors and counts their use |
| `src/images.ts` | Reads image sizes |
| `src/preview.ts` | Builds the brand preview page |
| `src/capture.ts` | Follows a capture plan on a phone or emulator and checks the results |
| `src/video.ts` | Reads size, length and smoothness from MP4 and WebM files |

The database has tables for apps, jobs, content history and costs. Content history rejects a repeated fingerprint for the same app.

App repositories are untrusted. Git runs without hooks, symlinks, submodules or LFS downloads, ignores saved GitHub logins, and receives the read-only token in memory only. File names Windows cannot store are skipped and counted.

## Planned free stack

These are choices, not working integrations. Each is verified again in its own stage.

| Need | Choice | Limit to know about |
|---|---|---|
| Scripts and strategy | Gemini API free tier | Google may use and review what is sent, so never send secrets or private source code |
| Hindi voice | Kokoro (open source) | Hindi quality must be judged by listening in Stage 10 |
| Video | Remotion | Free for individuals and companies of up to 3 people |
| Audio and encoding | FFmpeg | |
| App capture | Maestro, scrcpy, Android emulator | |
| Cloud runs | GitHub Actions | Standard machines are free for public repositories |
| Publishing | Official Meta API | Needs an Instagram professional account |

## Rules for a public repository

- Workflow logs are public. Never print keys, private repository names, app source or unpublished content.
- Do not upload private app source, builds or recordings as workflow artifacts.
- App builds run without access to publishing or AI keys.
- GitHub turns off schedules in public repositories after 60 days without repository activity. Stage 19 must handle this.
- Scheduled runs can be late or dropped, so publishing needs catch-up runs and a duplicate check.
