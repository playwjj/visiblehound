import { describe, expect, it } from 'vitest';
import { mentions, onDomain, parsePerplexity, perplexityBody, rate } from '../src/index.ts';

// Shape taken from the Agent API quickstart, docs.perplexity.ai, 2026-12-29.
const reply = (text: string, over: object = {}) => ({
  status: 'completed', model: 'openai/gpt-6-luna', effort: 'low@2026-11-11.0', error: null,
  output: [
    { type: 'search_results', queries: ['q'], results: [{ id: 1, url: 'https://a.example/x', title: 'A' }, { id: 2, url: 'https://www.mine.example/p', title: 'Mine' }] },
    { type: 'search_results', results: [{ id: 3, url: 'https://b.example/', title: 'B' }, { id: 4, url: 'javascript:alert(1)', title: 'bad' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] },
  ],
  usage: { cost: { currency: 'USD', total_cost: 0.00232 } }, ...over,
});

describe('Perplexity answers', () => {
  it('tells cited sources from those only found, in both marker styles', () => {
    for (const text of ['Use Mine[web:2][web:3].', 'Use Mine[2][3], since [2026].']) {
      const a = parsePerplexity(reply(text));
      expect(a).toMatchObject({ ok: true, searched: true, costUsd: 0.00232, model: 'openai/gpt-6-luna' });
      expect(a.sources.map((s) => [s.url, s.cited])).toEqual([['https://a.example/x', false], ['https://www.mine.example/p', true], ['https://b.example/', true]]);
    }
  });
  it('never treats an unfinished or unreadable answer as a result', () => {
    expect(parsePerplexity(reply('half', { status: 'incomplete' }))).toMatchObject({ ok: false, costUsd: 0.00232 });
    expect(parsePerplexity(reply('')).ok).toBe(false);
    for (const junk of [null, [], 'x', { output: 5 }, { output: [null, { type: 'message', content: 'x' }] }]) expect(parsePerplexity(junk)).toMatchObject({ ok: false, costUsd: null });
  });
  it('caps output and sends the question alone', () => {
    expect(perplexityBody('q', 'low')).toEqual({ effort: 'low', input: 'q', max_output_tokens: 8000, store: false });
  });
});

describe('matching', () => {
  it('finds brand names as words, and inside Chinese text', () => {
    expect(mentions('Try VisibleHound, or ace tools', ['visiblehound'])).toBe(true);
    expect(mentions('可以用VisibleHound检测', ['VisibleHound'])).toBe(true);
    expect(mentions('推荐星辰科技的产品', ['星辰科技'])).toBe(true);
    expect(mentions('a nice place', ['Ace', '', ' '])).toBe(false);
    expect(mentions('C++ (beta) wins', ['c++ (beta)'])).toBe(true);
  });
  it('matches domains and subdomains only', () => {
    expect(onDomain('https://www.mine.example/p', 'mine.example')).toBe(true);
    expect(onDomain('https://blog.mine.example/', 'mine.example')).toBe(true);
    expect(onDomain('https://notmine.example/', 'mine.example')).toBe(false);
    expect(onDomain('nonsense::', '')).toBe(false);
  });
  it('gives wide intervals for few samples', () => {
    expect(rate(0, 0)).toMatchObject({ low: 0, high: 1 });
    const r = rate(0, 3);
    expect(r.low).toBe(0);
    expect(r.high).toBeCloseTo(0.561, 2);
    expect(rate(50, 100).low).toBeCloseTo(0.404, 2);
  });
});
