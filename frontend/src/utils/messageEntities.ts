export interface LinkEntity {
  type: 'link';
  raw: string;
  href: string;
  protocol: 'http:' | 'https:';
  host: string;
  isPunycode: boolean;
}

export interface EmailEntity {
  type: 'email';
  raw: string;
  address: string;
}

export interface NumberEntity {
  type: 'number';
  raw: string;
  value: string;
}

export type TextEntitySegment =
  | { type: 'text'; value: string }
  | LinkEntity
  | EmailEntity
  | NumberEntity;

// Curated web TLDs for bare-domain links without scheme (deliberately excludes
// common source/file extensions like .go, .ts, .js, .md, .sh, .py, .rs, .json, .png).
const BARE_TLD_PATTERN =
  'com|cn|net|org|io|dev|app|ai|me|co|cc|xyz|top|edu|gov|info|biz|uk|jp|de|fr|kr|hk|tw|sg|im|gg|tv|page|site|cloud|tech|online|icu|ltd|pro|vip|club|work|fun|wiki|moe';

// Stop URLs before whitespace, HTML/shell delimiters, or CJK text/punctuation.
const URL_BODY_CHARS = '[^\\s<>"{}|\\\\^`\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]';

const ENTITY_REGEX = new RegExp(
  [
    // 1. Explicit http:// or https:// URL (highest priority so user@host or digits inside URLs stay intact).
    `(https?:\\/\\/${URL_BODY_CHARS}+)`,
    // 2. Email address (higher priority than bare domain and long numbers so 123456789@qq.com stays email).
    `(?<![A-Za-z0-9._%+\\-/])([A-Za-z0-9](?:[A-Za-z0-9._%+\\-]{0,62}[A-Za-z0-9])?@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\\.[A-Za-z]{2,24})(?![A-Za-z0-9._%+\\-])`,
    // 3. www. URL or bare web domain with curated TLD.
    `(?<![A-Za-z0-9@._/\\-])((?:www\\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,24}|(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+(?:${BARE_TLD_PATTERN}))(?::\\d{1,5})?(?:[/?#]${URL_BODY_CHARS}*)?)(?![A-Za-z0-9@])`,
    // 4. Long numeric sequence (8 or more consecutive ASCII digits, not embedded inside alphanumeric tokens).
    `(?<![A-Za-z0-9])(\\d{8,})(?![A-Za-z0-9])`,
  ].join('|'),
  'gi',
);

const SIMPLE_TRAILING_PUNCT = /^[.,;:!?'"~]+$/;

function countChar(str: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === ch) n++;
  }
  return n;
}

/**
 * Strips sentence-ending punctuation and unbalanced closing brackets from the end of a URL,
 * while preserving balanced parentheses like `https://en.wikipedia.org/wiki/Rust_(lang)`.
 */
function trimUrlTrailing(raw: string): string {
  let s = raw;
  while (s.length > 0) {
    const last = s[s.length - 1];
    if (SIMPLE_TRAILING_PUNCT.test(last)) {
      s = s.slice(0, -1);
      continue;
    }
    if (last === ')' && countChar(s, ')') > countChar(s, '(')) {
      s = s.slice(0, -1);
      continue;
    }
    if (last === ']' && countChar(s, ']') > countChar(s, '[')) {
      s = s.slice(0, -1);
      continue;
    }
    if (last === '}' && countChar(s, '}') > countChar(s, '{')) {
      s = s.slice(0, -1);
      continue;
    }
    break;
  }
  return s;
}

function buildLinkEntity(rawCandidate: string, addDefaultHttps: boolean): LinkEntity | null {
  const trimmed = trimUrlTrailing(rawCandidate);
  if (!trimmed) return null;

  const candidateHref = addDefaultHttps ? `https://${trimmed}` : trimmed;
  let parsed: URL;
  try {
    parsed = new URL(candidateHref);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname;
  if (!host) return null;
  // Require localhost, IP literal, or at least one dot in hostname.
  const isIpOrLocal = host === 'localhost' || /^[\d.]+$/.test(host) || host.startsWith('[');
  if (!isIpOrLocal && !host.includes('.')) {
    return null;
  }

  const isPunycode = host
    .split('.')
    .some((label) => label.toLowerCase().startsWith('xn--'));

  return {
    type: 'link',
    raw: trimmed,
    href: parsed.href,
    protocol: parsed.protocol,
    host: parsed.host,
    isPunycode,
  };
}

/**
 * Parses a plain text slice into text, link, email, and 8+-digit number segments.
 * Never allows dangerous URI schemes (javascript:, data:, file:, etc.).
 */
export function parseMessageEntities(text: string): TextEntitySegment[] {
  if (!text) return [];

  const out: TextEntitySegment[] = [];
  let lastIdx = 0;
  ENTITY_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ENTITY_REGEX.exec(text)) !== null) {
    const start = match.index;
    const explicitUrl = match[1];
    const email = match[2];
    const bareUrl = match[3];
    const longNum = match[4];

    let entity: LinkEntity | EmailEntity | NumberEntity | null = null;
    let consumedLen = match[0].length;

    if (explicitUrl) {
      entity = buildLinkEntity(explicitUrl, false);
      if (entity) {
        consumedLen = entity.raw.length;
      }
    } else if (email) {
      // Reject consecutive dots in local part.
      const atIdx = email.indexOf('@');
      if (atIdx > 0 && !email.slice(0, atIdx).includes('..')) {
        entity = {
          type: 'email',
          raw: email,
          address: email,
        };
      }
    } else if (bareUrl) {
      entity = buildLinkEntity(bareUrl, true);
      if (entity) {
        consumedLen = entity.raw.length;
      }
    } else if (longNum) {
      entity = {
        type: 'number',
        raw: longNum,
        value: longNum,
      };
    }

    if (!entity) {
      continue;
    }

    if (start > lastIdx) {
      out.push({ type: 'text', value: text.slice(lastIdx, start) });
    }
    out.push(entity);
    lastIdx = start + consumedLen;
    // Reset regex cursor if trailing punctuation was trimmed from a URL.
    ENTITY_REGEX.lastIndex = lastIdx;
  }

  if (lastIdx < text.length) {
    out.push({ type: 'text', value: text.slice(lastIdx) });
  }

  return out;
}

/**
 * Copies plain text to clipboard with legacy execCommand fallback for non-HTTPS LAN origins.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy textarea copy fallback.
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
