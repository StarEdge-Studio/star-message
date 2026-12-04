export interface QFaceDef {
  id: number;
  name: string;
  code: string; // Lowercase slash shorthand without leading '/'
  url: string;
  hasLongerPrefix: boolean;
}

const RAW_QFACES: ReadonlyArray<readonly [number, string, string]> = [
  [0, '惊讶', 'jy'],
  [5, '流泪', 'll'],
  [8, '睡', 'sh'],
  [11, '发怒', 'fn'],
  [12, '调皮', 'tp'],
  [14, '微笑', 'wx'],
  [15, '难过', 'ng'],
  [25, '困', 'ku'],
  [27, '流汗', 'lh'],
  [32, '疑问', 'yw'],
  [34, '晕', 'yu'],
  [38, '敲打', 'qd'],
  [39, '再见', 'zj'],
  [49, '拥抱', 'yb'],
  [53, '蛋糕', 'dg'],
  [75, '月亮', 'yl'],
  [76, '赞', 'za'],
  [77, '踩', 'ca'],
  [106, '委屈', 'wq'],
  [111, '可怜', 'kl'],
  [173, '泪奔', 'lb'],
  [174, '无奈', 'wn'],
  [178, '斜眼笑', 'xyx'],
  [181, '戳一戳', 'cyc'],
  [182, '笑哭', 'xk'],
  [212, '托腮', 'ts'],
  [262, '脑阔疼', 'nkt'],
  [263, '沧桑', 'cs'],
  [264, '捂脸', 'wul'],
  [265, '辣眼睛', 'lyj'],
  [268, '问号脸', 'whl'],
  [271, '吃瓜', 'cg'],
  [277, '汪汪', 'ww'],
  [285, '摸鱼', 'my'],
  [297, '拜谢', 'bax'],
  [311, '打call', 'dc'],
  [312, '变形', 'biax'],
  [314, '仔细分析', 'zxfx'],
  [317, '菜汪', 'cw'],
  [318, '崇拜', 'cb'],
  [319, '比心', 'bix'],
  [320, '庆祝', 'qz'],
  [325, '惊吓', 'jx'],
  [333, '烟花', 'yh'],
  [337, '花朵脸', 'hdl'],
  [338, '我想开了', 'wxkl'],
  [344, '大怨种', 'dyz'],
  [349, '坚强', 'jq'],
];

const ALL_CODES = RAW_QFACES.map(([, , code]) => code);

export const QFACE_LIST: readonly QFaceDef[] = RAW_QFACES.map(([id, name, code]) => ({
  id,
  name,
  code,
  url: `/qface/${id}.png`,
  hasLongerPrefix: ALL_CODES.some((other) => other !== code && other.startsWith(code)),
}));

export const QFACE_BY_ID = new Map<number, QFaceDef>(QFACE_LIST.map((f) => [f.id, f]));
export const QFACE_BY_CODE = new Map<string, QFaceDef>(QFACE_LIST.map((f) => [f.code, f]));

export type SlashInspection =
  | { kind: 'none' }
  | { kind: 'replace'; face: QFaceDef; tokenLen: number; trailing: string }
  | { kind: 'suggest'; query: string; tokenLen: number; matches: QFaceDef[] };

// Reject slash triggers directly after URL/path/identifier characters so URLs like https://a.com/ww stay intact.
const INVALID_PRE_SLASH = /[A-Za-z0-9_:/.-]/;

/**
 * Inspects the text immediately preceding the caret inside a text node for `/code` QFace shorthands.
 *
 * - Unambiguous exact matches (e.g. `/ww`, `/wul`, `/wxkl`, `/bax`, `/bix`, `/biax`) trigger immediate replacement.
 * - Ambiguous exact matches that are a prefix of a longer code (currently only `/wx` vs `/wxkl`):
 *   - While the user is still typing `/wx`, returns `suggest` (showing both `/wx` and `/wxkl`).
 *   - As soon as the user types any trailing character that does not continue `/wxkl` (e.g. space, punctuation,
 *     another letter, or Chinese), immediately converts `/wx` and preserves the trailing character (consuming a single space).
 */
export function inspectSlashTrigger(textBeforeCaret: string): SlashInspection {
  if (!textBeforeCaret) return { kind: 'none' };

  // Check Case A: user just finished typing `/code` at the very end of textBeforeCaret.
  const activeMatch = textBeforeCaret.match(/\/([A-Za-z]{1,6})$/);
  if (activeMatch) {
    const token = activeMatch[0];
    const query = activeMatch[1].toLowerCase();
    const slashIdx = textBeforeCaret.length - token.length;
    if (slashIdx > 0 && INVALID_PRE_SLASH.test(textBeforeCaret[slashIdx - 1])) {
      return { kind: 'none' };
    }

    const exact = QFACE_BY_CODE.get(query);
    if (exact && !exact.hasLongerPrefix) {
      return { kind: 'replace', face: exact, tokenLen: token.length, trailing: '' };
    }

    const matches = QFACE_LIST.filter((f) => f.code.startsWith(query));
    if (matches.length > 0) {
      // Exact prefix match first (e.g. `/wx` above `/wxkl`).
      matches.sort((a, b) => (a.code === query ? -1 : b.code === query ? 1 : a.code.localeCompare(b.code)));
      return { kind: 'suggest', query, tokenLen: token.length, matches: matches.slice(0, 8) };
    }

    // Check if the last typed letter diverged from a prefix-ambiguous exact match like `/wx` + `a` (not `k`).
    if (query.length >= 2) {
      const prevQuery = query.slice(0, -1);
      const prevFace = QFACE_BY_CODE.get(prevQuery);
      if (prevFace && prevFace.hasLongerPrefix) {
        const trailing = activeMatch[1].slice(-1);
        return { kind: 'replace', face: prevFace, tokenLen: token.length, trailing };
      }
    }
    return { kind: 'none' };
  }

  // Check Case B: user typed a non-letter delimiter (space, punctuation, CJK) right after a prefix-ambiguous code (e.g. `/wx `).
  const delimMatch = textBeforeCaret.match(/\/([A-Za-z]{2,5})([^A-Za-z])$/);
  if (delimMatch) {
    const token = delimMatch[0];
    const code = delimMatch[1].toLowerCase();
    const delim = delimMatch[2];
    const slashIdx = textBeforeCaret.length - token.length;
    if (slashIdx > 0 && INVALID_PRE_SLASH.test(textBeforeCaret[slashIdx - 1])) {
      return { kind: 'none' };
    }
    const face = QFACE_BY_CODE.get(code);
    if (face) {
      // Consume a single space acting as confirmation delimiter; preserve punctuation/CJK characters.
      return {
        kind: 'replace',
        face,
        tokenLen: token.length,
        trailing: delim === ' ' ? '' : delim,
      };
    }
  }

  return { kind: 'none' };
}

/**
 * Resolves any remaining unambiguous or exact `/code` tokens at send time (e.g. if user typed `/wx` and pressed Enter).
 */
export function replaceTrailingExactSlash(text: string): string {
  return text.replace(/(^|[^A-Za-z0-9_:/.-])\/([A-Za-z]{2,6})(?=$|[\s\u4e00-\u9fff.,!?，。！？；：、])/g, (full, pre: string, rawCode: string) => {
    const face = QFACE_BY_CODE.get(rawCode.toLowerCase());
    if (!face) return full;
    return `${pre}[qf:${face.id}]`;
  });
}

export type MessageSegment =
  | { type: 'text'; value: string }
  | { type: 'qface'; face: QFaceDef };

const TOKEN_RE = /\[qf:(\d+)\]/g;

export function parseQFaceSegments(text: string): MessageSegment[] {
  const out: MessageSegment[] = [];
  let lastIdx = 0;
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = TOKEN_RE.exec(text)) !== null) {
    const id = Number(match[1]);
    const face = QFACE_BY_ID.get(id);
    if (!face) continue;

    if (match.index > lastIdx) {
      out.push({ type: 'text', value: text.slice(lastIdx, match.index) });
    }
    out.push({ type: 'qface', face });
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < text.length) {
    out.push({ type: 'text', value: text.slice(lastIdx) });
  }
  return out;
}

/**
 * Returns true if the message contains only 1..3 QFace emojis and whitespace (renders larger sticker size).
 */
export function isPureQFaceBurst(segments: MessageSegment[]): boolean {
  let faceCount = 0;
  for (const seg of segments) {
    if (seg.type === 'text') {
      if (seg.value.trim().length > 0) return false;
    } else {
      faceCount++;
    }
  }
  return faceCount >= 1 && faceCount <= 3;
}

/**
 * Replaces `[qf:277]` tokens with human-readable `[汪汪]` for sidebar previews & quote excerpts.
 */
export function qfaceTokensToPlain(text: string): string {
  return text.replace(TOKEN_RE, (full, rawId: string) => {
    const face = QFACE_BY_ID.get(Number(rawId));
    return face ? `[${face.name}]` : full;
  });
}
