import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { mkdtemp, readdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { dec, enc } from '../crypto';
import { Db } from '../db';
import { EmbedQueue } from '../embeddings/embed.queue';
import { VectorStore } from '../search/vector.store';
import { GraphService } from '../graph/graph';

/** Obsidian note: strips YAML frontmatter, collects tags and [[wikilinks]], rewrites links as plain text for embedding. */
export function parseObsidian(raw: string, fileBase: string) {
  let body = raw.replace(/\r/g, ''), title = ''; const tags = new Set<string>(), links: string[] = [];
  const fm = body.match(/^---\n([\s\S]*?)\n---\n?/);
  if (fm) {
    body = body.slice(fm[0].length);
    const t = fm[1].match(/^title:[ \t]*(.+)$/m); if (t) title = t[1].trim().replace(/^["']|["']$/g, '');
    const clean = (v: string) => v.trim().replace(/^["'#]+|["']+$/g, '');
    const inline = fm[1].match(/^tags:[ \t]*\[(.*)\][ \t]*$/m), list = fm[1].match(/^tags:[ \t]*\n((?:[ \t]*-[ \t]*.+\n?)+)/m), single = fm[1].match(/^tags:[ \t]*([^\[\s].*)$/m);
    if (inline) inline[1].split(',').forEach(x => clean(x) && tags.add(clean(x)));
    else if (list) list[1].split('\n').forEach(l => clean(l.replace(/^\s*-\s*/, '')) && tags.add(clean(l.replace(/^\s*-\s*/, ''))));
    else if (single) single[1].split(/[, ]+/).forEach(x => clean(x) && tags.add(clean(x)));
  }
  body = body.replace(/(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, embed, target, alias) => { if (embed) return ''; links.push(target.trim()); return (alias || target).trim(); });
  for (const m of body.matchAll(/(^|\s)#([A-Za-z][\w/-]*)/g)) tags.add(m[2]);
  return { title: title || body.match(/^#\s+(.+)$/m)?.[1]?.trim() || fileBase, body: body.trim(), tags: [...tags], links: [...new Set(links)] };
}

@Injectable()
export class IngestionService {
  constructor(private db: Db, private q: EmbedQueue, private vs: VectorStore, private graph: GraphService) {}

  /** Idempotent upsert: unchanged checksum => no re-embedding (incremental sync). */
  async upsertNote(ws: string, n: { sourceId?: string; type: string; ref: string; title: string; text: string; url?: string }) {
    const checksum = createHash('sha256').update(n.title + '\n' + n.text).digest('hex');
    const [ex] = await this.db.q('SELECT id, checksum FROM notes WHERE workspace_id=$1 AND source_type=$2 AND source_ref=$3', [ws, n.type, n.ref]);
    if (ex && ex.checksum === checksum) return { id: ex.id, changed: false };
    const [row] = await this.db.q(`INSERT INTO notes(workspace_id,source_id,source_type,source_ref,title,content_text,source_url,checksum,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending')
      ON CONFLICT (workspace_id,source_type,source_ref) DO UPDATE SET title=$5, content_text=$6, checksum=$8, status='pending', updated_at=now() RETURNING id`,
      [ws, n.sourceId || null, n.type, n.ref, n.title, n.text, n.url || null, checksum]);
    await this.q.enqueue(row.id);
    return { id: row.id, changed: true };
  }

  private nh = (t: string) => ({ Authorization: `Bearer ${t}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' });
  async connectNotion(ws: string, token: string) {
    const r = await fetch('https://api.notion.com/v1/users/me', { headers: this.nh(token) });
    if (!r.ok) throw new BadRequestException('Invalid Notion token');
    const [s] = await this.db.q("INSERT INTO sources(workspace_id,type,config_enc) VALUES($1,'notion',$2) RETURNING id", [ws, enc(JSON.stringify({ token }))]);
    return { source_id: s.id };
  }

  async syncNotion(ws: string, sourceId: string) {
    const [s] = await this.db.q('SELECT * FROM sources WHERE id=$1 AND workspace_id=$2', [sourceId, ws]);
    if (!s) throw new NotFoundException('Source not found');
    const { token } = JSON.parse(dec(s.config_enc));
    await this.db.q("UPDATE sources SET status='syncing' WHERE id=$1", [sourceId]);
    let cursor: string | undefined, pages = 0, changed = 0;
    do {
      const r = await (await fetch('https://api.notion.com/v1/search', { method: 'POST', headers: this.nh(token), body: JSON.stringify({ filter: { property: 'object', value: 'page' }, page_size: 50, start_cursor: cursor }) })).json();
      for (const p of r.results || []) {
        const title = Object.values<any>(p.properties || {}).find(x => x.type === 'title')?.title?.map((t: any) => t.plain_text).join('') || 'Untitled';
        const text = await this.notionBlocks(token, p.id);
        const u = await this.upsertNote(ws, { sourceId, type: 'notion', ref: p.id, title, text, url: p.url });
        pages++; if (u.changed) changed++;
      }
      cursor = r.has_more ? r.next_cursor : undefined;
    } while (cursor);
    await this.db.q("UPDATE sources SET status='idle', last_sync_at=now() WHERE id=$1", [sourceId]);
    return { pages, changed };
  }
  private async notionBlocks(token: string, id: string, depth = 0): Promise<string> {
    let out = '', cursor: string | undefined;
    do {
      const url = `https://api.notion.com/v1/blocks/${id}/children?page_size=100${cursor ? '&start_cursor=' + cursor : ''}`;
      let res = await fetch(url, { headers: this.nh(token) });
      if (res.status === 429) { await new Promise(r => setTimeout(r, (+(res.headers.get('retry-after') || 1)) * 1000)); res = await fetch(url, { headers: this.nh(token) }); }
      const r = await res.json();
      for (const b of r.results || []) {
        const rt = b[b.type]?.rich_text?.map((t: any) => t.plain_text).join('') || '';
        const pre = b.type.startsWith('heading') ? '#'.repeat(+b.type.slice(-1)) + ' ' : b.type.includes('list_item') ? '- ' : '';
        if (rt) out += pre + rt + '\n\n';
        if (b.has_children && depth < 3) out += await this.notionBlocks(token, b.id, depth + 1);
      }
      cursor = r.has_more ? r.next_cursor : undefined;
    } while (cursor);
    return out;
  }

  /** Text extraction for uploads: md/txt, pdf (pdf-parse), docx (mammoth). */
  async extract(f: { originalname: string; buffer: Buffer }): Promise<string | null> {
    const n = f.originalname.toLowerCase();
    if (/\.(md|markdown|txt)$/.test(n)) return f.buffer.toString('utf8');
    if (n.endsWith('.pdf')) return this.pdfText(f.buffer);
    if (/\.(png|jpe?g|tiff?|bmp|webp)$/.test(n)) return this.imageText(f.buffer, n.split('.').pop()!);
    if (n.endsWith('.docx')) return (await require('mammoth').extractRawText({ buffer: f.buffer })).value;
    return null;
  }

  /** OCR (tesseract) for photos of notes and scanned pages. Language via OCR_LANG (default eng). */
  private async ocrImage(path: string): Promise<string> {
    try { return (await promisify(execFile)('tesseract', [path, '-', '-l', process.env.OCR_LANG || 'eng'], { maxBuffer: 20 * 1024 * 1024, timeout: 60000 })).stdout; }
    catch (e: any) { if (e.code === 'ENOENT') throw new Error('OCR is not installed on the server (tesseract)'); throw e; }
  }
  private async imageText(buf: Buffer, ext: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'sb-')), p = join(dir, 'in.' + ext);
    try { await writeFile(p, buf); return await this.ocrImage(p); } finally { await rm(dir, { recursive: true, force: true }); }
  }
  /** Scanned PDFs have no text layer: rasterise the first OCR_MAX_PAGES pages (default 30) and OCR them. */
  private async ocrPdf(dir: string, pdf: string): Promise<string> {
    await promisify(execFile)('pdftoppm', ['-r', '150', '-l', String(Number(process.env.OCR_MAX_PAGES || 30)), '-png', pdf, join(dir, 'pg')], { timeout: 120000 });
    let out = ''; for (const f of (await readdir(dir)).filter(x => /^pg-\d+\.png$/.test(x)).sort()) out += (await this.ocrImage(join(dir, f))) + '\n\n';
    return out;
  }

  /** pdftotext (poppler) handles modern PDFs reliably; pdf-parse is only a fallback where poppler isn't installed. */
  private async pdfText(buf: Buffer): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'sb-')), p = join(dir, 'in.pdf');
    try {
      await writeFile(p, buf);
      const text = (await promisify(execFile)('pdftotext', ['-enc', 'UTF-8', p, '-'], { maxBuffer: 50 * 1024 * 1024, timeout: 60000 })).stdout;
      if (text.replace(/\s/g, '').length >= 40) return text;
      const ocr = await this.ocrPdf(dir, p).catch((e: any) => { if (/OCR is not installed/.test(e.message) || e.code === 'ENOENT') return ''; throw e; }); // no text layer: try OCR
      return ocr.trim() ? ocr : text;
    } catch (e: any) {
      if (e.code !== 'ENOENT') throw e;
      return (await require('pdf-parse/lib/pdf-parse.js')(buf)).text;
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  private gh = (t?: string, raw = false) => ({ Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'User-Agent': 'second-brain', ...(t ? { Authorization: `Bearer ${t}` } : {}) });
  async connectGithub(ws: string, repo: string, token?: string) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) throw new BadRequestException('repo must look like owner/name');
    if (!(await fetch(`${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repo}`, { headers: this.gh(token) })).ok) throw new BadRequestException('Cannot access that repository (check the name and token)');
    const [s] = await this.db.q("INSERT INTO sources(workspace_id,type,config_enc) VALUES($1,'github',$2) RETURNING id", [ws, enc(JSON.stringify({ repo, token }))]);
    return { source_id: s.id };
  }
  async syncGithub(ws: string, sourceId: string) {
    const [s] = await this.db.q('SELECT * FROM sources WHERE id=$1 AND workspace_id=$2', [sourceId, ws]);
    const { repo, token } = JSON.parse(dec(s.config_enc)); let pages = 0, changed = 0;
    const put = async (ref: string, title: string, text: string, url?: string) => { const u = await this.upsertNote(ws, { sourceId, type: 'github', ref, title, text, url }); pages++; if (u.changed) changed++; };
    const rd = await fetch(`${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repo}/readme`, { headers: this.gh(token, true) });
    if (rd.ok) await put(`${repo}#readme`, `${repo} README`, await rd.text(), `https://github.com/${repo}`);
    for (let page = 1; page <= 3; page++) { // issues (PRs are returned too; skip them)
      const r = await fetch(`${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repo}/issues?state=all&per_page=50&page=${page}`, { headers: this.gh(token) });
      const items: any[] = r.ok ? await r.json() : [];
      for (const i of items) if (!i.pull_request && i.body) await put(`${repo}#${i.number}`, `#${i.number} ${i.title}`, i.body, i.html_url);
      if (items.length < 50) break;
    }
    await this.db.q("UPDATE sources SET last_sync_at=now(), status='idle' WHERE id=$1", [sourceId]);
    return { pages, changed };
  }
  /** Obsidian vault (.zip): markdown only; hidden folders (.obsidian, .trash), path traversal, oversized entries and huge archives are skipped. */
  async importVault(ws: string, buf: Buffer) {
    let zip: any; try { zip = new (require('adm-zip'))(buf); } catch { throw new BadRequestException('Not a valid zip file'); }
    const entries = zip.getEntries().filter((e: any) => !e.isDirectory);
    if (entries.length > 5000) throw new BadRequestException('Vault has too many files (max 5000)');
    let imported = 0, changed = 0, skipped = 0, total = 0;
    for (const e of entries) {
      const name = String(e.entryName).replace(/\\/g, '/').replace(/^\/+/, '');
      if (!name.toLowerCase().endsWith('.md')) continue;
      if (name.split('/').some(p => p.startsWith('.'))) { skipped++; continue; } // .obsidian, .trash, hidden files, '..'
      if (e.header.size > 2 * 1024 * 1024 || total + e.header.size > 200 * 1024 * 1024) { skipped++; continue; }
      const data: Buffer = e.getData(); total += data.length;
      if (data.length > 2 * 1024 * 1024) { skipped++; continue; } // declared size lied
      const p = parseObsidian(data.toString('utf8'), (name.split('/').pop() || name).replace(/\.md$/i, ''));
      if (!p.body) { skipped++; continue; }
      const u = await this.upsertNote(ws, { type: 'obsidian', ref: name, title: p.title, text: (p.tags.length ? `Tags: ${p.tags.join(', ')}\n\n` : '') + p.body });
      await this.db.q('DELETE FROM note_links WHERE note_id=$1', [u.id]);
      for (const t of p.links) await this.db.q('INSERT INTO note_links(note_id,workspace_id,target) VALUES($1,$2,$3)', [u.id, ws, t]);
      imported++; if (u.changed) changed++;
    }
    return { imported, changed, skipped };
  }

  /** Re-queue notes embedded with another model/dimension, plus any that never finished indexing. */
  async reindex(ws: string, version: string) {
    const rows = await this.db.q("UPDATE notes SET status='pending' WHERE workspace_id=$1 AND (embedding_version IS DISTINCT FROM $2 OR status <> 'indexed') RETURNING id", [ws, version]);
    for (const r of rows) await this.q.enqueue(r.id);
    return { queued: rows.length };
  }

  async deleteNote(ws: string, id: string) {
    const [own] = await this.db.q('SELECT id FROM notes WHERE id=$1 AND workspace_id=$2', [id, ws]);
    if (!own) throw new NotFoundException(); // check ownership BEFORE touching vectors or graph
    await this.vs.deleteNote(id);
    await this.graph.removeNote(id);
    await this.db.q('DELETE FROM notes WHERE id=$1 AND workspace_id=$2', [id, ws]);
  }
}

