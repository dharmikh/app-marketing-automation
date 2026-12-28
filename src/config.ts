import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Whether each provider can be used without paying. */
export const PROVIDERS = {
  text: { 'gemini-free': 'free', claude: 'paid' },
  // Google Chirp has a free allowance, but needs billing enabled and charges beyond it.
  voice: { kokoro: 'free', 'google-chirp': 'paid', elevenlabs: 'paid' },
} as const;

export interface Config {
  market: { country: string; language: string; timezone: string };
  cost: { freeOnly: boolean; dailyBudgetUsd: number; monthlyBudgetUsd: number };
  providers: { text: string; voice: string };
  instagram: { autoPublish: boolean; publishTime: string };
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function merge(base: Json, override: Json, at = ''): Json {
  const out: Json = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (!Object.hasOwn(base, key)) throw new Error(`Unknown setting: ${at}${key}`);
    const current = base[key];
    out[key] = isObject(current) && isObject(value) ? merge(current, value, `${at}${key}.`) : value;
  }
  return out;
}

export function validateConfig(raw: unknown): Config {
  const c = raw as Config;
  const errors: string[] = [];
  const check = (ok: boolean, message: string) => { if (!ok) errors.push(message); };

  check(/^[A-Z]{2}$/.test(c.market?.country), 'market.country must be a two-letter code such as IN');
  check(/^[a-z]{2,3}-[A-Z]{2}$/.test(c.market?.language), 'market.language must look like hi-IN');
  try {
    if (typeof c.market?.timezone !== 'string') throw new Error();
    new Intl.DateTimeFormat('en', { timeZone: c.market.timezone });
  } catch {
    errors.push('market.timezone must be a valid timezone such as Asia/Kolkata');
  }
  check(typeof c.cost?.freeOnly === 'boolean', 'cost.freeOnly must be true or false');
  for (const key of ['dailyBudgetUsd', 'monthlyBudgetUsd'] as const) {
    check(Number.isFinite(c.cost?.[key]) && c.cost[key] >= 0, `cost.${key} must be zero or more`);
  }
  for (const kind of ['text', 'voice'] as const) {
    const known: Record<string, string> = PROVIDERS[kind];
    const name = c.providers?.[kind];
    if (typeof name !== 'string' || !Object.hasOwn(known, name)) {
      errors.push(`providers.${kind} must be one of: ${Object.keys(known).join(', ')}`);
    } else if (c.cost?.freeOnly !== false && known[name] === 'paid') {
      errors.push(`providers.${kind} "${name}" can cost money, but cost.freeOnly is on`);
    }
  }
  check(typeof c.instagram?.autoPublish === 'boolean', 'instagram.autoPublish must be true or false');
  check(/^([01]\d|2[0-3]):[0-5]\d$/.test(c.instagram?.publishTime), 'instagram.publishTime must be HH:MM');

  if (errors.length) throw new Error(`Invalid configuration:\n- ${errors.join('\n- ')}`);
  return c;
}

/** Reads default.json, then applies your private overrides from local.json. */
export function loadConfig(root: string): Config {
  const read = (name: string) => JSON.parse(readFileSync(path.join(root, 'configuration', name), 'utf8')) as Json;
  const defaults = read('default.json');
  const hasLocal = existsSync(path.join(root, 'configuration', 'local.json'));
  return validateConfig(hasLocal ? merge(defaults, read('local.json')) : defaults);
}
