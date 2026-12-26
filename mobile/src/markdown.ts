export type Span = { text: string; kind: 'plain' | 'bold' | 'italic' | 'code' };
export type MarkdownLine = { kind: 'text' | 'heading' | 'code'; prefix: string; spans: Span[] };

// Deliberately limited Markdown: text only, no HTML interpretation or active links.
export function inlineMarkdown(text: string): Span[] {
  const spans: Span[] = [];
  const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index!;
    if (start > cursor) spans.push({ text: text.slice(cursor, start), kind: 'plain' });
    spans.push({ text: match[1] ?? match[2] ?? match[3], kind: match[1] !== undefined ? 'code' : match[2] !== undefined ? 'bold' : 'italic' });
    cursor = start + match[0].length;
  }
  if (cursor < text.length) spans.push({ text: text.slice(cursor), kind: 'plain' });
  return spans.length ? spans : [{ text: '', kind: 'plain' }];
}

export function parseMarkdown(content: string): MarkdownLine[] {
  const output: MarkdownLine[] = [];
  let fenced = false;
  for (const line of content.replace(/\r\n?/g, '\n').split('\n')) {
    if (fenced ? /^\s*```\s*$/.test(line) : /^\s*```[\w+-]*\s*$/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) { output.push({ kind: 'code', prefix: '', spans: [{ text: line, kind: 'code' }] }); continue; }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
    output.push({ kind: heading ? 'heading' : 'text', prefix: bullet ? '• ' : '', spans: inlineMarkdown(heading?.[1] ?? bullet?.[1] ?? line) });
  }
  return output;
}
