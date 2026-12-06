import { describe, expect, it } from 'vitest';
import { parseMessageEntities } from './messageEntities';

describe('parseMessageEntities', () => {
  it('recognizes explicit http/https URLs and trims trailing CJK or sentence punctuation cleanly', () => {
    const segs = parseMessageEntities(
      '看下 https://github.com/StarEdge-Studio/star-message?a=1#top，还有 (https://en.wikipedia.org/wiki/Rust_(lang)).',
    );
    const links = segs.filter((s) => s.type === 'link');
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({
      type: 'link',
      raw: 'https://github.com/StarEdge-Studio/star-message?a=1#top',
      href: 'https://github.com/StarEdge-Studio/star-message?a=1#top',
      protocol: 'https:',
      host: 'github.com',
      isPunycode: false,
    });
    expect(links[1]).toMatchObject({
      type: 'link',
      raw: 'https://en.wikipedia.org/wiki/Rust_(lang)',
      href: 'https://en.wikipedia.org/wiki/Rust_(lang)',
      protocol: 'https:',
      host: 'en.wikipedia.org',
    });
    // Ensure trimmed trailing `).` stays intact as text.
    expect(segs[segs.length - 1]).toEqual({ type: 'text', value: ').' });
  });

  it('recognizes www and bare web domains while ignoring code/file names and dangerous schemes', () => {
    const segs = parseMessageEntities(
      '官网 www.example.com/docs 和 github.com/koishijs/QFace，文件 config.json / main.go / script.sh，忽略 javascript:alert(1)',
    );
    const links = segs.filter((s) => s.type === 'link');
    expect(links.map((l) => l.raw)).toEqual([
      'www.example.com/docs',
      'github.com/koishijs/QFace',
    ]);
    expect(links[0].href).toBe('https://www.example.com/docs');
    expect(links[1].href).toBe('https://github.com/koishijs/QFace');
  });

  it('recognizes email addresses without splitting them into numbers or bare domains', () => {
    const segs = parseMessageEntities('联系 123456789@qq.com 或 alice.bob+test@sub.example.org 即可');
    const emails = segs.filter((s) => s.type === 'email');
    const links = segs.filter((s) => s.type === 'link');
    const nums = segs.filter((s) => s.type === 'number');

    expect(emails.map((e) => e.address)).toEqual([
      '123456789@qq.com',
      'alice.bob+test@sub.example.org',
    ]);
    expect(links).toHaveLength(0);
    expect(nums).toHaveLength(0);
  });

  it('recognizes 8+ digit long numbers while skipping 7-digit numbers, URL digits, and alphanumeric tokens', () => {
    const segs = parseMessageEntities(
      '短号1234567不认，QQ12345678不切字母，单号：202612060001 手机13800138000，链接 https://example.com/order/9988776655',
    );
    const nums = segs.filter((s) => s.type === 'number');
    const links = segs.filter((s) => s.type === 'link');

    expect(nums.map((n) => n.value)).toEqual(['202612060001', '13800138000']);
    expect(links).toHaveLength(1);
    expect(links[0].raw).toBe('https://example.com/order/9988776655');
  });

  it('flags HTTP unencrypted links and punycode IDN hostnames accurately', () => {
    const segs = parseMessageEntities('http://xn--bcher-kva.example/test');
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({
      type: 'link',
      protocol: 'http:',
      host: 'xn--bcher-kva.example',
      isPunycode: true,
    });
  });
});
