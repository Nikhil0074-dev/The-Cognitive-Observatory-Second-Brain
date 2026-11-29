export const esc = (s: string) => String(s ?? '').replace(/[<>"]/g, '');
/** Keep only the sources the answer actually cites ([1], [2]...); if it cites none, keep all. */
export function citedOnly<T extends { n: number }>(answer: string, cites: T[]): T[] {
  const used = new Set([...answer.matchAll(/\[(\d+)\]/g)].map(m => +m[1]));
  return used.size ? cites.filter(c => used.has(c.n)) : cites;
}
export function cleanHistory(h: any): { role: string; content: string }[] {
  return (Array.isArray(h) ? h : []).filter(m => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string').slice(-6).map(m => ({ role: m.role, content: m.content.slice(0, 2000) }));
}
