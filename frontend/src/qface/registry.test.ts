import { describe, expect, it } from 'vitest';
import {
  inspectSlashTrigger,
  isPureQFaceBurst,
  parseQFaceSegments,
  QFACE_BY_CODE,
  QFACE_BY_ID,
  QFACE_LIST,
  qfaceTokensToPlain,
  replaceTrailingExactSlash,
} from './registry';

describe('QFace APNG registry & PC slash shortcuts', () => {
  it('registers all 48 unique IDs and unique slash codes', () => {
    expect(QFACE_LIST).toHaveLength(48);
    expect(QFACE_BY_ID.size).toBe(48);
    expect(QFACE_BY_CODE.size).toBe(48);

    // Fixed mappings explicitly requested by user
    expect(QFACE_BY_ID.get(277)?.code).toBe('ww');
    expect(QFACE_BY_ID.get(264)?.code).toBe('wul');

    // Single-character 2-letter pinyin codes
    expect(QFACE_BY_ID.get(8)?.code).toBe('sh');
    expect(QFACE_BY_ID.get(25)?.code).toBe('ku');
    expect(QFACE_BY_ID.get(34)?.code).toBe('yu');
    expect(QFACE_BY_ID.get(76)?.code).toBe('za');
    expect(QFACE_BY_ID.get(77)?.code).toBe('ca');

    // Collision resolution (拜谢 / 比心 / 变形)
    expect(QFACE_BY_ID.get(297)?.code).toBe('bax');
    expect(QFACE_BY_ID.get(319)?.code).toBe('bix');
    expect(QFACE_BY_ID.get(312)?.code).toBe('biax');
  });

  it('replaces unambiguous slash shorthands immediately and ignores URLs', () => {
    const ww = inspectSlashTrigger('哈哈/ww');
    expect(ww.kind).toBe('replace');
    if (ww.kind === 'replace') {
      expect(ww.face.id).toBe(277);
      expect(ww.tokenLen).toBe(3);
      expect(ww.trailing).toBe('');
    }

    const wul = inspectSlashTrigger('/wul');
    expect(wul.kind).toBe('replace');
    if (wul.kind === 'replace') {
      expect(wul.face.id).toBe(264);
    }

    // Must not trigger inside URLs or file paths
    expect(inspectSlashTrigger('https://example.com/ww').kind).toBe('none');
    expect(inspectSlashTrigger('foo/jy').kind).toBe('none');
  });

  it('handles /wx vs /wxkl prefix gracefully without blocking either emoji', () => {
    // Typing /wx offers both /wx and /wxkl
    const wx = inspectSlashTrigger('/wx');
    expect(wx.kind).toBe('suggest');
    if (wx.kind === 'suggest') {
      expect(wx.matches.map((m) => m.code)).toEqual(['wx', 'wxkl']);
    }

    // Continuing to /wxkl immediately resolves to 我想开了 (338)
    const wxkl = inspectSlashTrigger('/wxkl');
    expect(wxkl.kind).toBe('replace');
    if (wxkl.kind === 'replace') {
      expect(wxkl.face.id).toBe(338);
    }

    // Delimiting /wx with space or CJK immediately resolves to 微笑 (14)
    const wxSpace = inspectSlashTrigger('/wx ');
    expect(wxSpace.kind).toBe('replace');
    if (wxSpace.kind === 'replace') {
      expect(wxSpace.face.id).toBe(14);
      expect(wxSpace.trailing).toBe('');
    }

    const wxCjk = inspectSlashTrigger('/wx哈');
    expect(wxCjk.kind).toBe('replace');
    if (wxCjk.kind === 'replace') {
      expect(wxCjk.face.id).toBe(14);
      expect(wxCjk.trailing).toBe('哈');
    }

    // Pressing Enter directly on /wx resolves at send time too
    expect(replaceTrailingExactSlash('你好 /wx')).toBe('你好 [qf:14]');
  });

  it('parses [qf:id] segments, detects pure sticker bursts, and formats plain previews', () => {
    const segs = parseQFaceSegments('早安[qf:277]加油[qf:264]');
    expect(segs).toHaveLength(4);
    expect(isPureQFaceBurst(segs)).toBe(false);
    expect(qfaceTokensToPlain('早安[qf:277]加油[qf:264]')).toBe('早安[汪汪]加油[捂脸]');

    const burst = parseQFaceSegments('[qf:277][qf:264]');
    expect(isPureQFaceBurst(burst)).toBe(true);
  });
});
