import { Injectable } from '@nestjs/common';

@Injectable()
export class Llm {
  get enabled() { return !!process.env.ANTHROPIC_API_KEY; }
  async chat(system: string, messages: { role: string; content: string }[], max = 900): Promise<string> {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.LLM_MODEL || 'claude-haiku-5-5', max_tokens: max, system: system || undefined, messages }),
    });
    if (!r.ok) throw new Error(`LLM ${r.status}`);
    return ((await r.json()).content || []).map((c: any) => c.text || '').join('').trim();
  }
  complete(prompt: string, max = 300) { return this.chat('', [{ role: 'user', content: prompt }], max); }
  async json<T = any>(prompt: string, max = 900): Promise<T> {
    return JSON.parse((await this.complete(prompt, max)).replace(/```json|```/g, '').trim());
  }
}
