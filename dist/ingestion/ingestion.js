"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.IngestionService = void 0;
exports.parseObsidian = parseObsidian;
const common_1 = require("@nestjs/common");
const child_process_1 = require("child_process");
const crypto_1 = require("crypto");
const promises_1 = require("fs/promises");
const os_1 = require("os");
const path_1 = require("path");
const util_1 = require("util");
const crypto_2 = require("../crypto");
const db_1 = require("../db");
const embed_queue_1 = require("../embeddings/embed.queue");
const vector_store_1 = require("../search/vector.store");
const graph_1 = require("../graph/graph");
/** Obsidian note: strips YAML frontmatter, collects tags and [[wikilinks]], rewrites links as plain text for embedding. */
function parseObsidian(raw, fileBase) {
    let body = raw.replace(/\r/g, ''), title = '';
    const tags = new Set(), links = [];
    const fm = body.match(/^---\n([\s\S]*?)\n---\n?/);
    if (fm) {
        body = body.slice(fm[0].length);
        const t = fm[1].match(/^title:[ \t]*(.+)$/m);
        if (t)
            title = t[1].trim().replace(/^["']|["']$/g, '');
        const clean = (v) => v.trim().replace(/^["'#]+|["']+$/g, '');
        const inline = fm[1].match(/^tags:[ \t]*\[(.*)\][ \t]*$/m), list = fm[1].match(/^tags:[ \t]*\n((?:[ \t]*-[ \t]*.+\n?)+)/m), single = fm[1].match(/^tags:[ \t]*([^\[\s].*)$/m);
        if (inline)
            inline[1].split(',').forEach(x => clean(x) && tags.add(clean(x)));
        else if (list)
            list[1].split('\n').forEach(l => clean(l.replace(/^\s*-\s*/, '')) && tags.add(clean(l.replace(/^\s*-\s*/, ''))));
        else if (single)
            single[1].split(/[, ]+/).forEach(x => clean(x) && tags.add(clean(x)));
    }
    body = body.replace(/(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, embed, target, alias) => { if (embed)
        return ''; links.push(target.trim()); return (alias || target).trim(); });
    for (const m of body.matchAll(/(^|\s)#([A-Za-z][\w/-]*)/g))
        tags.add(m[2]);
    return { title: title || body.match(/^#\s+(.+)$/m)?.[1]?.trim() || fileBase, body: body.trim(), tags: [...tags], links: [...new Set(links)] };
}
let IngestionService = class IngestionService {
    constructor(db, q, vs, graph) {
        this.db = db;
        this.q = q;
        this.vs = vs;
        this.graph = graph;
        this.nh = (t) => ({ Authorization: `Bearer ${t}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' });
        this.gh = (t, raw = false) => ({ Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'User-Agent': 'second-brain', ...(t ? { Authorization: `Bearer ${t}` } : {}) });
    }
    /** Idempotent upsert: unchanged checksum => no re-embedding (incremental sync). */
    async upsertNote(ws, n) {
        const checksum = (0, crypto_1.createHash)('sha256').update(n.title + '\n' + n.text).digest('hex');
        const [ex] = await this.db.q('SELECT id, checksum FROM notes WHERE workspace_id=$1 AND source_type=$2 AND source_ref=$3', [ws, n.type, n.ref]);
        if (ex && ex.checksum === checksum)
            return { id: ex.id, changed: false };
        const [row] = await this.db.q(`INSERT INTO notes(workspace_id,source_id,source_type,source_ref,title,content_text,source_url,checksum,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending')
      ON CONFLICT (workspace_id,source_type,source_ref) DO UPDATE SET title=$5, content_text=$6, checksum=$8, status='pending', updated_at=now() RETURNING id`, [ws, n.sourceId || null, n.type, n.ref, n.title, n.text, n.url || null, checksum]);
        await this.q.enqueue(row.id);
        return { id: row.id, changed: true };
    }
    async connectNotion(ws, token) {
        const r = await fetch('https://api.notion.com/v1/users/me', { headers: this.nh(token) });
        if (!r.ok)
            throw new common_1.BadRequestException('Invalid Notion token');
        const [s] = await this.db.q("INSERT INTO sources(workspace_id,type,config_enc) VALUES($1,'notion',$2) RETURNING id", [ws, (0, crypto_2.enc)(JSON.stringify({ token }))]);
        return { source_id: s.id };
    }
    async syncNotion(ws, sourceId) {
        const [s] = await this.db.q('SELECT * FROM sources WHERE id=$1 AND workspace_id=$2', [sourceId, ws]);
        if (!s)
            throw new common_1.NotFoundException('Source not found');
        const { token } = JSON.parse((0, crypto_2.dec)(s.config_enc));
        await this.db.q("UPDATE sources SET status='syncing' WHERE id=$1", [sourceId]);
        let cursor, pages = 0, changed = 0;
        do {
            const r = await (await fetch('https://api.notion.com/v1/search', { method: 'POST', headers: this.nh(token), body: JSON.stringify({ filter: { property: 'object', value: 'page' }, page_size: 50, start_cursor: cursor }) })).json();
            for (const p of r.results || []) {
                const title = Object.values(p.properties || {}).find(x => x.type === 'title')?.title?.map((t) => t.plain_text).join('') || 'Untitled';
                const text = await this.notionBlocks(token, p.id);
                const u = await this.upsertNote(ws, { sourceId, type: 'notion', ref: p.id, title, text, url: p.url });
                pages++;
                if (u.changed)
                    changed++;
            }
            cursor = r.has_more ? r.next_cursor : undefined;
        } while (cursor);
        await this.db.q("UPDATE sources SET status='idle', last_sync_at=now() WHERE id=$1", [sourceId]);
        return { pages, changed };
    }
    async notionBlocks(token, id, depth = 0) {
        let out = '', cursor;
        do {
            const url = `https://api.notion.com/v1/blocks/${id}/children?page_size=100${cursor ? '&start_cursor=' + cursor : ''}`;
            let res = await fetch(url, { headers: this.nh(token) });
            if (res.status === 429) {
                await new Promise(r => setTimeout(r, (+(res.headers.get('retry-after') || 1)) * 1000));
                res = await fetch(url, { headers: this.nh(token) });
            }
            const r = await res.json();
            for (const b of r.results || []) {
                const rt = b[b.type]?.rich_text?.map((t) => t.plain_text).join('') || '';
                const pre = b.type.startsWith('heading') ? '#'.repeat(+b.type.slice(-1)) + ' ' : b.type.includes('list_item') ? '- ' : '';
                if (rt)
                    out += pre + rt + '\n\n';
                if (b.has_children && depth < 3)
                    out += await this.notionBlocks(token, b.id, depth + 1);
            }
            cursor = r.has_more ? r.next_cursor : undefined;
        } while (cursor);
        return out;
    }
    /** Text extraction for uploads: md/txt, pdf (pdf-parse), docx (mammoth). */
    async extract(f) {
        const n = f.originalname.toLowerCase();
        if (/\.(md|markdown|txt)$/.test(n))
            return f.buffer.toString('utf8');
        if (n.endsWith('.pdf'))
            return this.pdfText(f.buffer);
        if (/\.(png|jpe?g|tiff?|bmp|webp)$/.test(n))
            return this.imageText(f.buffer, n.split('.').pop());
        if (n.endsWith('.docx'))
            return (await require('mammoth').extractRawText({ buffer: f.buffer })).value;
        return null;
    }
    /** OCR (tesseract) for photos of notes and scanned pages. Language via OCR_LANG (default eng). */
    async ocrImage(path) {
        try {
            return (await (0, util_1.promisify)(child_process_1.execFile)('tesseract', [path, '-', '-l', process.env.OCR_LANG || 'eng'], { maxBuffer: 20 * 1024 * 1024, timeout: 60000 })).stdout;
        }
        catch (e) {
            if (e.code === 'ENOENT')
                throw new Error('OCR is not installed on the server (tesseract)');
            throw e;
        }
    }
    async imageText(buf, ext) {
        const dir = await (0, promises_1.mkdtemp)((0, path_1.join)((0, os_1.tmpdir)(), 'sb-')), p = (0, path_1.join)(dir, 'in.' + ext);
        try {
            await (0, promises_1.writeFile)(p, buf);
            return await this.ocrImage(p);
        }
        finally {
            await (0, promises_1.rm)(dir, { recursive: true, force: true });
        }
    }
    /** Scanned PDFs have no text layer: rasterise the first OCR_MAX_PAGES pages (default 30) and OCR them. */
    async ocrPdf(dir, pdf) {
        await (0, util_1.promisify)(child_process_1.execFile)('pdftoppm', ['-r', '150', '-l', String(Number(process.env.OCR_MAX_PAGES || 30)), '-png', pdf, (0, path_1.join)(dir, 'pg')], { timeout: 120000 });
        let out = '';
        for (const f of (await (0, promises_1.readdir)(dir)).filter(x => /^pg-\d+\.png$/.test(x)).sort())
            out += (await this.ocrImage((0, path_1.join)(dir, f))) + '\n\n';
        return out;
    }
    /** pdftotext (poppler) handles modern PDFs reliably; pdf-parse is only a fallback where poppler isn't installed. */
    async pdfText(buf) {
        const dir = await (0, promises_1.mkdtemp)((0, path_1.join)((0, os_1.tmpdir)(), 'sb-')), p = (0, path_1.join)(dir, 'in.pdf');
        try {
            await (0, promises_1.writeFile)(p, buf);
            const text = (await (0, util_1.promisify)(child_process_1.execFile)('pdftotext', ['-enc', 'UTF-8', p, '-'], { maxBuffer: 50 * 1024 * 1024, timeout: 60000 })).stdout;
            if (text.replace(/\s/g, '').length >= 40)
                return text;
            const ocr = await this.ocrPdf(dir, p).catch((e) => { if (/OCR is not installed/.test(e.message) || e.code === 'ENOENT')
                return ''; throw e; }); // no text layer: try OCR
            return ocr.trim() ? ocr : text;
        }
        catch (e) {
            if (e.code !== 'ENOENT')
                throw e;
            return (await require('pdf-parse/lib/pdf-parse.js')(buf)).text;
        }
        finally {
            await (0, promises_1.rm)(dir, { recursive: true, force: true });
        }
    }
    async connectGithub(ws, repo, token) {
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo || ''))
            throw new common_1.BadRequestException('repo must look like owner/name');
        if (!(await fetch(`${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repo}`, { headers: this.gh(token) })).ok)
            throw new common_1.BadRequestException('Cannot access that repository (check the name and token)');
        const [s] = await this.db.q("INSERT INTO sources(workspace_id,type,config_enc) VALUES($1,'github',$2) RETURNING id", [ws, (0, crypto_2.enc)(JSON.stringify({ repo, token }))]);
        return { source_id: s.id };
    }
    async syncGithub(ws, sourceId) {
        const [s] = await this.db.q('SELECT * FROM sources WHERE id=$1 AND workspace_id=$2', [sourceId, ws]);
        const { repo, token } = JSON.parse((0, crypto_2.dec)(s.config_enc));
        let pages = 0, changed = 0;
        const put = async (ref, title, text, url) => { const u = await this.upsertNote(ws, { sourceId, type: 'github', ref, title, text, url }); pages++; if (u.changed)
            changed++; };
        const rd = await fetch(`${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repo}/readme`, { headers: this.gh(token, true) });
        if (rd.ok)
            await put(`${repo}#readme`, `${repo} README`, await rd.text(), `https://github.com/${repo}`);
        for (let page = 1; page <= 3; page++) { // issues (PRs are returned too; skip them)
            const r = await fetch(`${process.env.GITHUB_API_URL || 'https://api.github.com'}/repos/${repo}/issues?state=all&per_page=50&page=${page}`, { headers: this.gh(token) });
            const items = r.ok ? await r.json() : [];
            for (const i of items)
                if (!i.pull_request && i.body)
                    await put(`${repo}#${i.number}`, `#${i.number} ${i.title}`, i.body, i.html_url);
            if (items.length < 50)
                break;
        }
        await this.db.q("UPDATE sources SET last_sync_at=now(), status='idle' WHERE id=$1", [sourceId]);
        return { pages, changed };
    }
    /** Obsidian vault (.zip): markdown only; hidden folders (.obsidian, .trash), path traversal, oversized entries and huge archives are skipped. */
    async importVault(ws, buf) {
        let zip;
        try {
            zip = new (require('adm-zip'))(buf);
        }
        catch {
            throw new common_1.BadRequestException('Not a valid zip file');
        }
        const entries = zip.getEntries().filter((e) => !e.isDirectory);
        if (entries.length > 5000)
            throw new common_1.BadRequestException('Vault has too many files (max 5000)');
        let imported = 0, changed = 0, skipped = 0, total = 0;
        for (const e of entries) {
            const name = String(e.entryName).replace(/\\/g, '/').replace(/^\/+/, '');
            if (!name.toLowerCase().endsWith('.md'))
                continue;
            if (name.split('/').some(p => p.startsWith('.'))) {
                skipped++;
                continue;
            } // .obsidian, .trash, hidden files, '..'
            if (e.header.size > 2 * 1024 * 1024 || total + e.header.size > 200 * 1024 * 1024) {
                skipped++;
                continue;
            }
            const data = e.getData();
            total += data.length;
            if (data.length > 2 * 1024 * 1024) {
                skipped++;
                continue;
            } // declared size lied
            const p = parseObsidian(data.toString('utf8'), (name.split('/').pop() || name).replace(/\.md$/i, ''));
            if (!p.body) {
                skipped++;
                continue;
            }
            const u = await this.upsertNote(ws, { type: 'obsidian', ref: name, title: p.title, text: (p.tags.length ? `Tags: ${p.tags.join(', ')}\n\n` : '') + p.body });
            await this.db.q('DELETE FROM note_links WHERE note_id=$1', [u.id]);
            for (const t of p.links)
                await this.db.q('INSERT INTO note_links(note_id,workspace_id,target) VALUES($1,$2,$3)', [u.id, ws, t]);
            imported++;
            if (u.changed)
                changed++;
        }
        return { imported, changed, skipped };
    }
    /** Re-queue notes embedded with another model/dimension, plus any that never finished indexing. */
    async reindex(ws, version) {
        const rows = await this.db.q("UPDATE notes SET status='pending' WHERE workspace_id=$1 AND (embedding_version IS DISTINCT FROM $2 OR status <> 'indexed') RETURNING id", [ws, version]);
        for (const r of rows)
            await this.q.enqueue(r.id);
        return { queued: rows.length };
    }
    async deleteNote(ws, id) {
        const [own] = await this.db.q('SELECT id FROM notes WHERE id=$1 AND workspace_id=$2', [id, ws]);
        if (!own)
            throw new common_1.NotFoundException(); // check ownership BEFORE touching vectors or graph
        await this.vs.deleteNote(id);
        await this.graph.removeNote(id);
        await this.db.q('DELETE FROM notes WHERE id=$1 AND workspace_id=$2', [id, ws]);
    }
};
exports.IngestionService = IngestionService;
exports.IngestionService = IngestionService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [db_1.Db, embed_queue_1.EmbedQueue, vector_store_1.VectorStore, graph_1.GraphService])
], IngestionService);
