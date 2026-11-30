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
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DriveController = exports.OneNoteController = exports.Connectors = exports.htmlToText = void 0;
exports.zoteroText = zoteroText;
const common_1 = require("@nestjs/common");
const jwt_1 = require("@nestjs/jwt");
const auth_1 = require("../auth/auth");
const roles_1 = require("../roles");
const crypto_1 = require("../crypto");
const db_1 = require("../db");
const ingestion_1 = require("./ingestion");
const ZOT = () => process.env.ZOTERO_API_URL || 'https://api.zotero.org';
const G = { auth: () => process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth', token: () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token', api: () => process.env.GOOGLE_API_URL || 'https://www.googleapis.com' };
const MIME_EXT = { 'application/pdf': '.pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx', 'text/plain': '.txt', 'text/markdown': '.md' };
const GDOC = 'application/vnd.google-apps.document';
const MS = { auth: () => process.env.MS_AUTH_URL || `https://login.microsoftonline.com/${process.env.MS_TENANT || 'common'}/oauth2/v2.0/authorize`, token: () => process.env.MS_TOKEN_URL || `https://login.microsoftonline.com/${process.env.MS_TENANT || 'common'}/oauth2/v2.0/token`, api: () => process.env.GRAPH_API_URL || 'https://graph.microsoft.com/v1.0' };
const htmlToText = (h) => String(h || '').replace(/<head[\s\S]*?<\/head>/gi, '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<\/(td|th)>/gi, ' ').replace(/<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
exports.htmlToText = htmlToText;
/** One Zotero library item (+ its child notes) as a readable note. */
function zoteroText(d, notes = []) {
    const au = (d.creators || []).map((c) => c.name || [c.firstName, c.lastName].filter(Boolean).join(' ')).filter(Boolean);
    return [`# ${d.title || 'Untitled'}`, au.length && `Authors: ${au.join('; ')}`, d.date && `Date: ${d.date}`, d.publicationTitle && `Published in: ${d.publicationTitle}`, (d.DOI || d.url) && `Link: ${d.DOI ? 'https://doi.org/' + d.DOI : d.url}`, d.abstractNote, (d.tags || []).length && `Tags: ${d.tags.map((t) => t.tag).join(', ')}`, ...notes.map(n => `Note: ${n}`)].filter(Boolean).join('\n\n');
}
let Connectors = class Connectors {
    constructor(db, ing, jwt) {
        this.db = db;
        this.ing = ing;
        this.jwt = jwt;
        // ---------------- Zotero (Web API v3, personal API key) ----------------
        this.zh = (key) => ({ 'Zotero-API-Key': key, 'Zotero-API-Version': '3' });
    }
    async connectZotero(ws, userId, apiKey) {
        if (!/^\d+$/.test(userId) || !apiKey)
            throw new common_1.BadRequestException('Zotero needs your numeric user ID and an API key');
        if (!(await fetch(`${ZOT()}/users/${userId}/items?limit=1`, { headers: this.zh(apiKey) })).ok)
            throw new common_1.BadRequestException('Zotero rejected that user ID / API key');
        const [s] = await this.db.q("INSERT INTO sources(workspace_id,type,config_enc) VALUES($1,'zotero',$2) RETURNING id", [ws, (0, crypto_1.enc)(JSON.stringify({ userId, apiKey }))]);
        return { source_id: s.id };
    }
    async syncZotero(ws, sid) {
        const [s] = await this.db.q('SELECT config_enc FROM sources WHERE id=$1 AND workspace_id=$2', [sid, ws]);
        const { userId, apiKey } = JSON.parse((0, crypto_1.dec)(s.config_enc));
        const items = [];
        for (let start = 0; start < 1000; start += 100) {
            const r = await fetch(`${ZOT()}/users/${userId}/items?limit=100&start=${start}`, { headers: this.zh(apiKey) });
            if (!r.ok)
                throw new Error(`Zotero ${r.status}`);
            const page = await r.json();
            items.push(...page);
            if (page.length < 100)
                break;
        }
        const notes = new Map();
        for (const it of items)
            if (it.data.itemType === 'note' && it.data.parentItem)
                notes.set(it.data.parentItem, [...(notes.get(it.data.parentItem) || []), (0, exports.htmlToText)(it.data.note)]);
        let pages = 0, changed = 0;
        for (const it of items) {
            const d = it.data;
            if (['attachment', 'annotation'].includes(d.itemType) || d.parentItem)
                continue;
            const standalone = d.itemType === 'note', text = standalone ? (0, exports.htmlToText)(d.note) : zoteroText(d, notes.get(it.key));
            if (!text.trim())
                continue;
            const title = standalone ? text.split('\n')[0].slice(0, 120) : d.title || 'Untitled';
            const u = await this.ing.upsertNote(ws, { sourceId: sid, type: 'zotero', ref: it.key, title, text, url: d.url || `https://www.zotero.org/users/${userId}/items/${it.key}` });
            pages++;
            if (u.changed)
                changed++;
        }
        await this.db.q("UPDATE sources SET last_sync_at=now(), status='idle' WHERE id=$1", [sid]);
        return { pages, changed };
    }
    // ---------------- Google Drive (OAuth 2.0 authorization-code flow, read-only scope) ----------------
    cfg() {
        const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret, GOOGLE_REDIRECT_URI: redirect } = process.env;
        if (!id || !secret || !redirect)
            throw new common_1.HttpException('Google Drive is not configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI)', 503);
        return { id, secret, redirect };
    }
    driveAuthUrl(ws, sub) {
        const c = this.cfg(), state = this.jwt.sign({ ws, sub, purpose: 'drive' }, { expiresIn: '10m' }); // binds the callback to this account
        return `${G.auth()}?` + new URLSearchParams({ client_id: c.id, redirect_uri: c.redirect, response_type: 'code', scope: 'https://www.googleapis.com/auth/drive.readonly', access_type: 'offline', prompt: 'consent', state }).toString();
    }
    async tokenCall(body, url = G.token()) {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
        if (!r.ok)
            throw new Error(`Token endpoint ${r.status}`);
        return r.json();
    }
    async driveCallback(code, state) {
        const c = this.cfg();
        let p;
        try {
            p = this.jwt.verify(state);
        }
        catch {
            throw new common_1.BadRequestException('Invalid or expired state');
        }
        if (p.purpose !== 'drive')
            throw new common_1.BadRequestException('Invalid state');
        const t = await this.tokenCall({ code, client_id: c.id, client_secret: c.secret, redirect_uri: c.redirect, grant_type: 'authorization_code' });
        if (!t.refresh_token)
            throw new common_1.BadRequestException('Google did not return a refresh token; revoke the app and reconnect');
        await this.db.q("INSERT INTO sources(workspace_id,type,config_enc) VALUES($1,'drive',$2)", [p.ws, (0, crypto_1.enc)(JSON.stringify({ refresh_token: t.refresh_token }))]);
    }
    async syncDrive(ws, sid) {
        const c = this.cfg(), [s] = await this.db.q('SELECT config_enc FROM sources WHERE id=$1 AND workspace_id=$2', [sid, ws]);
        const { access_token } = await this.tokenCall({ refresh_token: JSON.parse((0, crypto_1.dec)(s.config_enc)).refresh_token, client_id: c.id, client_secret: c.secret, grant_type: 'refresh_token' });
        const h = { Authorization: `Bearer ${access_token}` }, mimes = [GDOC, ...Object.keys(MIME_EXT)];
        const q = `trashed=false and (${mimes.map(m => `mimeType='${m}'`).join(' or ')})`;
        const files = [];
        let pageToken = '';
        do {
            const r = await fetch(`${G.api()}/drive/v3/files?` + new URLSearchParams({ q, pageSize: '100', fields: 'nextPageToken,files(id,name,mimeType,size,webViewLink)', ...(pageToken ? { pageToken } : {}) }), { headers: h });
            if (!r.ok)
                throw new Error(`Drive list ${r.status}`);
            const j = await r.json();
            files.push(...(j.files || []));
            pageToken = j.nextPageToken || '';
        } while (pageToken && files.length < 200);
        let pages = 0, changed = 0, skipped = 0;
        for (const f of files.slice(0, 200)) {
            try {
                if (Number(f.size || 0) > 25 * 1024 * 1024) {
                    skipped++;
                    continue;
                }
                const url = f.mimeType === GDOC ? `${G.api()}/drive/v3/files/${f.id}/export?mimeType=text/plain` : `${G.api()}/drive/v3/files/${f.id}?alt=media`;
                const r = await fetch(url, { headers: h });
                if (!r.ok) {
                    skipped++;
                    continue;
                }
                const buf = Buffer.from(await r.arrayBuffer()), ext = f.mimeType === GDOC ? '.txt' : MIME_EXT[f.mimeType] || '';
                const text = await this.ing.extract({ originalname: f.name.replace(/\.\w{1,5}$/, '') + ext, buffer: buf });
                if (!text?.trim()) {
                    skipped++;
                    continue;
                }
                const u = await this.ing.upsertNote(ws, { sourceId: sid, type: 'drive', ref: f.id, title: f.name.replace(/\.\w{1,5}$/, ''), text, url: f.webViewLink });
                pages++;
                if (u.changed)
                    changed++;
            }
            catch {
                skipped++;
            } // one unreadable file never aborts the sync
        }
        await this.db.q("UPDATE sources SET last_sync_at=now(), status='idle' WHERE id=$1", [sid]);
        return { pages, changed, skipped };
    }
    // ---------------- OneNote (Microsoft Graph, OAuth 2.0 authorization-code flow, Notes.Read) ----------------
    msCfg() {
        const { MS_CLIENT_ID: id, MS_CLIENT_SECRET: secret, MS_REDIRECT_URI: redirect } = process.env;
        if (!id || !secret || !redirect)
            throw new common_1.HttpException('OneNote is not configured (MS_CLIENT_ID / MS_CLIENT_SECRET / MS_REDIRECT_URI)', 503);
        return { id, secret, redirect };
    }
    onenoteAuthUrl(ws, sub) {
        const c = this.msCfg(), state = this.jwt.sign({ ws, sub, purpose: 'onenote' }, { expiresIn: '10m' });
        return `${MS.auth()}?` + new URLSearchParams({ client_id: c.id, response_type: 'code', redirect_uri: c.redirect, response_mode: 'query', scope: 'offline_access Notes.Read', state }).toString();
    }
    async onenoteCallback(code, state) {
        const c = this.msCfg();
        let p;
        try {
            p = this.jwt.verify(state);
        }
        catch {
            throw new common_1.BadRequestException('Invalid or expired state');
        }
        if (p.purpose !== 'onenote')
            throw new common_1.BadRequestException('Invalid state');
        const t = await this.tokenCall({ code, client_id: c.id, client_secret: c.secret, redirect_uri: c.redirect, grant_type: 'authorization_code', scope: 'offline_access Notes.Read' }, MS.token());
        if (!t.refresh_token)
            throw new common_1.BadRequestException('Microsoft did not return a refresh token (offline_access scope missing?)');
        await this.db.q("INSERT INTO sources(workspace_id,type,config_enc) VALUES($1,'onenote',$2)", [p.ws, (0, crypto_1.enc)(JSON.stringify({ refresh_token: t.refresh_token }))]);
    }
    async syncOnenote(ws, sid) {
        const c = this.msCfg(), [s] = await this.db.q('SELECT config_enc FROM sources WHERE id=$1 AND workspace_id=$2', [sid, ws]);
        const t = await this.tokenCall({ refresh_token: JSON.parse((0, crypto_1.dec)(s.config_enc)).refresh_token, client_id: c.id, client_secret: c.secret, grant_type: 'refresh_token', scope: 'offline_access Notes.Read' }, MS.token());
        // Microsoft ROTATES refresh tokens: keep the new one or the next sync fails with invalid_grant
        if (t.refresh_token)
            await this.db.q('UPDATE sources SET config_enc=$2 WHERE id=$1', [sid, (0, crypto_1.enc)(JSON.stringify({ refresh_token: t.refresh_token }))]);
        const h = { Authorization: `Bearer ${t.access_token}` };
        const get = async (url) => { let r = await fetch(url, { headers: h }); if (r.status === 429) {
            await new Promise(x => setTimeout(x, Math.min(+(r.headers.get('retry-after') || 1), 5) * 1000));
            r = await fetch(url, { headers: h });
        } return r; };
        const pagesList = [];
        let next = `${MS.api()}/me/onenote/pages?$top=100&$select=id,title,links`;
        while (next && pagesList.length < 300) {
            const r = await get(next);
            if (!r.ok)
                throw new Error(`OneNote list ${r.status}`);
            const j = await r.json();
            pagesList.push(...(j.value || []));
            next = j['@odata.nextLink'];
        }
        let pages = 0, changed = 0, skipped = 0;
        for (const p of pagesList.slice(0, 300)) {
            try {
                const r = await get(`${MS.api()}/me/onenote/pages/${p.id}/content`);
                if (!r.ok) {
                    skipped++;
                    continue;
                }
                const text = (0, exports.htmlToText)(await r.text());
                if (!text) {
                    skipped++;
                    continue;
                }
                const u = await this.ing.upsertNote(ws, { sourceId: sid, type: 'onenote', ref: p.id, title: p.title || 'Untitled', text, url: p.links?.oneNoteWebUrl?.href });
                pages++;
                if (u.changed)
                    changed++;
            }
            catch {
                skipped++;
            }
        }
        await this.db.q("UPDATE sources SET last_sync_at=now(), status='idle' WHERE id=$1", [sid]);
        return { pages, changed, skipped };
    }
};
exports.Connectors = Connectors;
exports.Connectors = Connectors = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [db_1.Db, ingestion_1.IngestionService, jwt_1.JwtService])
], Connectors);
let OneNoteController = class OneNoteController {
    constructor(c) {
        this.c = c;
    }
    url(r) { return { url: this.c.onenoteAuthUrl(r.user.ws, r.user.sub) }; }
    async callback(code, state, error, res) {
        const front = process.env.FRONTEND_URL || 'http://localhost:8080';
        try {
            if (error || !code)
                throw new Error(error || 'no code');
            await this.c.onenoteCallback(code, state);
            res.redirect(`${front}/?onenote=connected`);
        }
        catch (e) {
            console.warn('onenote callback failed:', e.message);
            res.redirect(`${front}/?onenote=error`);
        }
    }
};
exports.OneNoteController = OneNoteController;
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Get)('auth-url'),
    (0, common_1.UseGuards)(auth_1.AuthGuard),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], OneNoteController.prototype, "url", null);
__decorate([
    (0, common_1.Get)('callback'),
    __param(0, (0, common_1.Query)('code')),
    __param(1, (0, common_1.Query)('state')),
    __param(2, (0, common_1.Query)('error')),
    __param(3, (0, common_1.Res)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, String, String, Object]),
    __metadata("design:returntype", Promise)
], OneNoteController.prototype, "callback", null);
exports.OneNoteController = OneNoteController = __decorate([
    (0, common_1.Controller)('sources/onenote'),
    __metadata("design:paramtypes", [Connectors])
], OneNoteController);
let DriveController = class DriveController {
    constructor(c) {
        this.c = c;
    }
    url(r) { return { url: this.c.driveAuthUrl(r.user.ws, r.user.sub) }; }
    async callback(code, state, error, res) {
        const front = process.env.FRONTEND_URL || 'http://localhost:8080';
        try {
            if (error || !code)
                throw new Error(error || 'no code');
            await this.c.driveCallback(code, state);
            res.redirect(`${front}/?drive=connected`);
        }
        catch (e) {
            console.warn('drive callback failed:', e.message);
            res.redirect(`${front}/?drive=error`);
        }
    }
};
exports.DriveController = DriveController;
__decorate([
    (0, roles_1.Role)('editor'),
    (0, common_1.Get)('auth-url'),
    (0, common_1.UseGuards)(auth_1.AuthGuard),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], DriveController.prototype, "url", null);
__decorate([
    (0, common_1.Get)('callback'),
    __param(0, (0, common_1.Query)('code')),
    __param(1, (0, common_1.Query)('state')),
    __param(2, (0, common_1.Query)('error')),
    __param(3, (0, common_1.Res)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, String, String, Object]),
    __metadata("design:returntype", Promise)
], DriveController.prototype, "callback", null);
exports.DriveController = DriveController = __decorate([
    (0, common_1.Controller)('sources/drive'),
    __metadata("design:paramtypes", [Connectors])
], DriveController);
