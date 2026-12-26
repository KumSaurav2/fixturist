import type { Faker } from '@faker-js/faker';
import { formatDate } from '../project';

/**
 * 'text' values are prose a user reads (titles, descriptions) and get
 * stretched in the long-text variant. 'token' values (emails, URLs, ids)
 * keep their shape.
 */
export type StringKind = 'text' | 'token';

export interface StringGuess {
  value: string;
  kind: StringKind;
}

type Rule = [RegExp, (f: Faker, seed: string, ctx: GuessContext) => string, StringKind];

export interface GuessContext {
  /** Project date-time format (see projectDateFormat); ISO 8601 when undefined. */
  dateFormat?: string;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const titleCase = (s: string) => s.split(' ').map(cap).join(' ');

// Order matters: first match wins. Patterns are tested against the prop name.
const STRING_RULES: Rule[] = [
  [/e-?mail/i, (f) => f.internet.email().toLowerCase(), 'token'],
  [/(avatar|profile(pic|image|photo))/i, (_f, s) => `https://i.pravatar.cc/150?u=${s}`, 'token'],
  [/(image|img|photo|picture|thumbnail|cover|banner|poster|^src$)/i, (_f, s) => `https://picsum.photos/seed/${s}/640/360`, 'token'],
  [/logo/i, (_f, s) => `https://picsum.photos/seed/${s}/120/120`, 'token'],
  [/(url|href|link|website|homepage)$/i, (f) => f.internet.url(), 'token'],
  [/(uuid|guid)/i, (f) => f.string.uuid(), 'token'],
  [/^(id|key)$|[a-z]Id$|_id$|ID$/, (f) => f.string.alphanumeric(8), 'token'],
  [/slug/i, (f) => f.lorem.slug(3), 'token'],
  [/^first_?name$/i, (f) => f.person.firstName(), 'text'],
  [/^last_?name$/i, (f) => f.person.lastName(), 'text'],
  [/(user_?name|handle|login)$/i, (f) => f.internet.username().toLowerCase(), 'token'],
  [/(full_?name|author|owner|^name$|person|customer|assignee|recipient|sender)/i, (f) => f.person.fullName(), 'text'],
  [/(company|organi[sz]ation|brand|vendor)/i, (f) => f.company.name(), 'text'],
  [/(job|position)_?title|^role$/i, (f) => f.person.jobTitle(), 'text'],
  [/phone|mobile|tel$/i, (f) => f.phone.number({ style: 'national' }), 'token'],
  [/(street|address)/i, (f) => f.location.streetAddress(), 'text'],
  [/city/i, (f) => f.location.city(), 'text'],
  [/country/i, (f) => f.location.country(), 'text'],
  [/(zip|postal)/i, (f) => f.location.zipCode(), 'token'],
  [/^(date|time|timestamp|deadline|birthday|dob)|(Date|Time|Deadline|Birthday)|_(date|time)|[a-z]At$/, (f, _s, ctx) => {
    const d = f.date.recent({ days: 30, refDate: '2025-01-15T00:00:00Z' });
    return ctx.dateFormat ? formatDate(d, ctx.dateFormat) : d.toISOString();
  }, 'token'],
  [/colou?r|hex|bg$|background/i, (f) => f.color.rgb({ format: 'hex' }), 'token'],
  [/currency/i, (f) => f.finance.currencyCode(), 'token'],
  [/(price|amount|cost|total|balance|salary)/i, (f) => `$${f.commerce.price({ min: 5, max: 500 })}`, 'token'],
  [/status/i, (f) => f.helpers.arrayElement(['active', 'pending', 'completed']), 'token'],
  [/(icon)/i, (f) => f.helpers.arrayElement(['star', 'heart', 'bell', 'check']), 'token'],
  [/(lang|locale)/i, () => 'en-US', 'token'],
  [/placeholder/i, () => 'Type something…', 'text'],
  [/(tag|category|label|chip|badge)s?$/i, (f) => cap(f.word.noun()), 'text'],
  [/(button|cta|action)_?(text|label)?$/i, (f) => cap(f.word.verb()), 'text'],
  [/(title|heading|headline|subject|caption)/i, (f) => titleCase(f.lorem.words(3)), 'text'],
  [/(product|item)_?name/i, (f) => f.commerce.productName(), 'text'],
  [/(description|desc|body|content|text|message|bio|summary|comment|note|details|excerpt|subtitle|hint|helper)/i, (f) => f.lorem.sentence(10), 'text'],
  [/(error)/i, () => 'Something went wrong. Please try again.', 'text'],
];

type NumRule = [RegExp, (f: Faker) => number];

const NUMBER_RULES: NumRule[] = [
  // apiStatus, getUserAPIStatus, statusCode, responseStatus: 200 = success (HTTP OK, and
  // the API_SUCCESS value of MobX-promise style loaders), so previews show loaded content.
  [/status(code)?$/i, () => 200],
  [/(price|amount|cost|total|balance|salary)/i, (f) => Number(f.commerce.price({ min: 5, max: 500 }))],
  [/(percent|progress|completion)/i, (f) => f.number.int({ min: 10, max: 90 })],
  [/(rating|stars|score)/i, (f) => f.number.float({ min: 3, max: 5, fractionDigits: 1 })],
  [/age$/i, (f) => f.number.int({ min: 18, max: 70 })],
  [/year/i, (f) => f.number.int({ min: 2018, max: 2025 })],
  [/(width|height|size)$/i, () => 200],
  [/(lat)/i, (f) => f.location.latitude()],
  [/(lng|lon)/i, (f) => f.location.longitude()],
  [/(count|quantity|qty|total|num|max|limit|step|index|page|unread|likes|views|followers)/i, (f) => f.number.int({ min: 1, max: 42 })],
  [/^(date|time|timestamp)|(Date|Time|Timestamp)|_(date|time)|[a-z]At$/, () => Date.UTC(2025, 0, 15, 10, 30)],
];

function callFakerPath(f: Faker, pathStr: string): unknown {
  let cur: unknown = f;
  let parent: unknown;
  for (const part of pathStr.split('.')) {
    parent = cur;
    cur = (cur as Record<string, unknown> | undefined)?.[part];
  }
  return typeof cur === 'function' ? (cur as (...a: unknown[]) => unknown).call(parent) : undefined;
}

export function guessString(
  f: Faker,
  propName: string,
  seed: string,
  fakerMap: Record<string, string> = {},
  ctx: GuessContext = {},
): StringGuess {
  for (const [pattern, fakerPath] of Object.entries(fakerMap)) {
    let re: RegExp;
    try {
      re = new RegExp(pattern, 'i');
    } catch {
      continue;
    }
    if (re.test(propName)) {
      const v = callFakerPath(f, fakerPath);
      if (v !== undefined) return { value: String(v), kind: 'token' };
    }
  }
  for (const [re, gen, kind] of STRING_RULES) {
    if (re.test(propName)) return { value: gen(f, seed, ctx), kind };
  }
  // Unknown name: short readable words.
  return { value: cap(f.lorem.words(2)), kind: 'text' };
}

export function guessNumber(f: Faker, propName: string): number {
  for (const [re, gen] of NUMBER_RULES) {
    if (re.test(propName)) return gen(f);
  }
  return f.number.int({ min: 1, max: 100 });
}

/** Stretches prose for the long-text variant. */
export function longText(f: Faker, base: string): string {
  return `${base} ${f.lorem.paragraph(6)}`;
}

/** Stable 32-bit hash for seeding. */
export function hashSeed(...parts: Array<string | number>): number {
  let h = 2166136261;
  for (const ch of parts.join('|')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
