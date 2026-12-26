import { describe, expect, it } from 'vitest';
import { inlineMarkdown, parseMarkdown } from '../src/markdown';
describe('safe message formatting', () => {
  it('renders bold, italics and inline code without markers', () => {
    expect(inlineMarkdown('**Hi** *there* `a*b`')).toEqual([
      { text: 'Hi', kind: 'bold' }, { text: ' ', kind: 'plain' },
      { text: 'there', kind: 'italic' }, { text: ' ', kind: 'plain' }, { text: 'a*b', kind: 'code' }
    ]);
  });
  it('handles headings, bullets and code without interpreting code', () => {
    const lines = parseMarkdown('# Heading\n- **Item**\n```ts\n**plain**\n```');
    expect(lines.map(line => line.kind)).toEqual(['heading', 'text', 'code']);
    expect(lines[1].prefix).toBe('• ');
    expect(lines[2].spans).toEqual([{ text: '**plain**', kind: 'code' }]);
  });
  it('keeps HTML, URLs and malformed formatting inert', () => {
    const content = '<script>alert(1)</script> [link](javascript:alert(1)) **unfinished';
    expect(parseMarkdown(content)[0].spans.map(s => s.text).join('')).toBe(content);
  });
});
