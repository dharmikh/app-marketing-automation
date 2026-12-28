import { mkdirSync } from 'node:fs';
import path from 'node:path';

/** Generated-content folders. All of them are ignored by Git. */
export const FOLDERS = [
  'app-analysis',
  ...['logo', 'screenshots', 'screen-recordings', 'icons', 'branding'].map((d) => `app-assets/${d}`),
  ...['landscape', 'square', 'portrait'].flatMap((d) => [
    `google-app-campaign/image-prompts/${d}`,
    `google-app-campaign/videos/${d}`,
  ]),
  'google-app-campaign/video-scripts/hindi',
  'google-app-campaign/storyboards',
  ...['hindi-voiceovers', 'background-music', 'sound-effects', 'final-mixed-audio'].map(
    (d) => `google-app-campaign/audio/${d}`,
  ),
  'google-app-campaign/subtitles/hindi',
  'google-app-campaign/subtitles/hinglish',
  ...['daily-reels', 'hindi-scripts', 'hindi-voiceovers', 'subtitles', 'reel-covers', 'captions',
    'hashtags', 'scheduled', 'published', 'failed'].map((d) => `instagram/${d}`),
  'content-history',
  'media-licenses',
  'automation-logs',
];

export function createFolders(root: string): void {
  for (const folder of FOLDERS) mkdirSync(path.join(root, folder), { recursive: true });
}
