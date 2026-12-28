import { lineAt, readSource, withoutComments } from './source.ts';
import type { AppInformation } from './analyze.ts';

/** `text` must appear in active (not commented-out) code of `file`. */
interface Proof { file: string; text: string }
interface Item { name: string; details: string; evidence: Proof[] }

/** Written by a reviewer (a person or an AI) after reading the source, then checked by code. */
export interface FeatureReview {
  commit: string;
  category: string;
  type: 'App' | 'Game';
  summary: string;
  audience: string;
  features: (Item & { strength: 'strong' | 'supporting' | 'minor' })[];
  /** Things ads must not claim, although the app's text or code may suggest them. */
  doNotClaim: Item[];
  /** Problems the owner should know about before advertising. */
  warnings: Item[];
}

/** Checks every quote against the source and returns the problems found. */
export function checkReview(root: string, review: FeatureReview, commit: string): string[] {
  const problems: string[] = [];
  if (review.commit !== commit) problems.push(`The review is for ${review.commit?.slice(0, 7)}, but the app is at ${commit.slice(0, 7)}`);
  if (!['App', 'Game'].includes(review.type)) problems.push('type must be App or Game');
  for (const key of ['category', 'summary', 'audience'] as const) if (!review[key]?.trim()) problems.push(`${key} is missing`);
  if (!review.features?.length) problems.push('No features listed');
  for (const group of ['features', 'doNotClaim', 'warnings'] as const) {
    for (const item of review[group] ?? []) {
      if (!item.evidence?.length) problems.push(`"${item.name}" has no evidence`);
      for (const { file, text } of item.evidence ?? []) {
        const source = readSource(root, file);
        if (source === undefined) problems.push(`"${item.name}": ${file} does not exist`);
        else if (!text?.trim() || !withoutComments(source).includes(text)) problems.push(`"${item.name}": quote not found in ${file}`);
      }
    }
  }
  return problems;
}

export function reviewToMarkdown(root: string, info: AppInformation, review: FeatureReview): string {
  const section = (title: string, items: Item[]) => items.length === 0 ? [] : [`## ${title}`, '', ...items.flatMap((item) => [
    `### ${item.name}`, '', item.details, '',
    ...item.evidence.map(({ file, text }) => {
      const source = withoutComments(readSource(root, file) ?? '');
      return `- \`${file}:${lineAt(source, source.indexOf(text))}\``;
    }), '',
  ])];
  const strength = (level: string) => review.features.filter((f) => f.strength === level);
  return [
    `# ${info.name?.value ?? 'App'}: features`, '',
    review.summary, '',
    `| | |`, `|---|---|`,
    `| Category | ${review.category} |`, `| Type | ${review.type} |`, `| Audience | ${review.audience} |`,
    `| Package | ${info.packageName?.value ?? 'not found'} |`, `| Version | ${info.version?.value ?? 'not found'} |`,
    `| Source checked | ${info.commit.slice(0, 7)} |`, '',
    ...section('Warnings before advertising', review.warnings),
    ...section('Strongest features', strength('strong')),
    ...section('Supporting features', strength('supporting')),
    ...section('Minor features', strength('minor')),
    ...section('Do not claim in ads', review.doNotClaim),
  ].join('\n');
}
