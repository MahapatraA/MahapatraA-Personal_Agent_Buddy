export type MemoryText = { title: string; content: string };
const stop = new Set('a an and are as at be by can could do does for from had has have how i in is it me my of on or our please should so tell that the their them this to us was were what when where which who why will with would you your'.split(' '));
function terms(text: string) {
  return new Set((text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(t => t.length > 1 && !stop.has(t)).slice(0, 512));
}
/** Deterministic, local lexical matching. Ties retain repository recency order. */
export function rankMemory<T extends MemoryText>(rows: readonly T[], query: string): T[] {
  const q = terms(query);
  if (!q.size) return [];
  return rows.map(row => {
    const title = terms(row.title), content = terms(row.content);
    let score = 0;
    for (const t of q) score += (title.has(t) ? 3 : 0) + (content.has(t) ? 1 : 0);
    return { row, score };
  }).filter(r => r.score > 0).sort((a, b) => b.score - a.score).map(r => r.row);
}
export const MEMORY_CONTEXT_LIMIT = 2400;
export const MEMORY_CONTEXT_MAX_ITEMS = 5;
export function memoryContext(rows: readonly MemoryText[]): MemoryText[] {
  const items: MemoryText[] = [];
  for (const { title, content } of rows) {
    if (items.length >= MEMORY_CONTEXT_MAX_ITEMS) break;
    const candidate = [...items, { title, content }];
    // Bound serialized length including escaped characters; no IDs, timestamps or account data.
    if (JSON.stringify(candidate).length <= MEMORY_CONTEXT_LIMIT) items.push({ title, content });
  }
  return items;
}
