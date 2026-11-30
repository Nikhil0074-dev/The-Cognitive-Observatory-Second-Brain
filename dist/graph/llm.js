"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Llm = void 0;
const common_1 = require("@nestjs/common");
let Llm = class Llm {
    get enabled() { return !!process.env.ANTHROPIC_API_KEY; }
    async chat(system, messages, max = 900) {
        const r = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
            body: JSON.stringify({ model: process.env.LLM_MODEL || 'claude-haiku-5-5', max_tokens: max, system: system || undefined, messages }),
        });
        if (!r.ok)
            throw new Error(`LLM ${r.status}`);
        return ((await r.json()).content || []).map((c) => c.text || '').join('').trim();
    }
    complete(prompt, max = 300) { return this.chat('', [{ role: 'user', content: prompt }], max); }
    async json(prompt, max = 900) {
        return JSON.parse((await this.complete(prompt, max)).replace(/```json|```/g, '').trim());
    }
};
exports.Llm = Llm;
exports.Llm = Llm = __decorate([
    (0, common_1.Injectable)()
], Llm);
