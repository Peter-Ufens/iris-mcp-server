import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.mock('../src/utils/http-fetch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/utils/http-fetch.js')>()),
  fetchJson: vi.fn(),
}));

import { fetchJson } from '../src/utils/http-fetch.js';
import {
  tool,
  resolveSearchEngine,
  assertLoopbackSearxUrl,
} from '../src/tools/web-search-v2.js';

const mockFetchJson = vi.mocked(fetchJson);

function payloadOf(result: { content: { text: string }[] }): Record<string, unknown> {
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

describe('web-search-v2', () => {
  const envBackup = { ...process.env };

  beforeEach(() => {
    mockFetchJson.mockReset();
    delete process.env.BRAVE_API_KEY;
    delete process.env.IRIS_SEARXNG_URL;
    delete process.env.IRIS_WEB_SEARCH_KEENABLE;
    delete process.env.KEENABLE_API_KEY;
    vi.stubGlobal('fetch', undefined);
  });

  afterEach(() => {
    // process.env.X = undefined ecrirait la chaine "undefined" : on supprime ou on restaure
    for (const k of [
      'BRAVE_API_KEY',
      'IRIS_SEARXNG_URL',
      'IRIS_WEB_SEARCH_KEENABLE',
      'KEENABLE_API_KEY',
    ] as const) {
      if (envBackup[k] === undefined) delete process.env[k];
      else process.env[k] = envBackup[k];
    }
    vi.unstubAllGlobals();
  });

  it('id et categorie', () => {
    expect(tool.id).toBe('web-search-v2');
    expect(tool.category).toBe('web');
  });

  it('assertLoopbackSearxUrl refuse non-loopback', () => {
    expect(() => assertLoopbackSearxUrl('https://searx.example/')).toThrow(/loopback/);
    expect(assertLoopbackSearxUrl('http://127.0.0.1:8080/').hostname).toBe('127.0.0.1');
    // IPv6 loopback accepte (crochets), voisins refuses
    expect(assertLoopbackSearxUrl('http://[::1]:8080/').port).toBe('8080');
    expect(() => assertLoopbackSearxUrl('http://[::2]:8080/')).toThrow(/loopback/);
    expect(() => assertLoopbackSearxUrl('http://127.0.0.1.nip.io/')).toThrow(/loopback/);
    expect(() => assertLoopbackSearxUrl('http://user:pw@127.0.0.1/')).toThrow(/credentials/);
  });

  it('resolveSearchEngine : brave > searx > keenable > ddg', () => {
    expect(resolveSearchEngine({}).engine).toBe('duckduckgo-instant-answer');
    expect(resolveSearchEngine({ IRIS_WEB_SEARCH_KEENABLE: '1' }).engine).toBe('keenable');
    expect(
      resolveSearchEngine({ IRIS_SEARXNG_URL: 'http://127.0.0.1:8080', IRIS_WEB_SEARCH_KEENABLE: '1' })
        .engine,
    ).toBe('searxng');
    expect(
      resolveSearchEngine({
        BRAVE_API_KEY: 'x',
        IRIS_SEARXNG_URL: 'http://127.0.0.1:8080',
        IRIS_WEB_SEARCH_KEENABLE: '1',
      }).engine,
    ).toBe('brave');
    expect(resolveSearchEngine({ IRIS_WEB_SEARCH_KEENABLE: '0' }).engine).toBe(
      'duckduckgo-instant-answer',
    );
  });

  it('Keenable eteint : pas d appel api.keenable.ai', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    mockFetchJson.mockResolvedValue({ Heading: '', AbstractText: '', AbstractURL: '', RelatedTopics: [] });
    const p = payloadOf(await tool.execute({ query: 'test iris', limit: 3 }));
    expect(p.engine).toBe('duckduckgo-instant-answer');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Keenable allume : mappe les resultats https, sans cle dans la sortie', async () => {
    process.env.IRIS_WEB_SEARCH_KEENABLE = '1';
    process.env.KEENABLE_API_KEY = 'secret-keenable-not-real';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
        expect(String(url)).toBe('https://api.keenable.ai/v1/search');
        expect(init?.method).toBe('POST');
        expect(init?.headers?.Authorization).toBe('Bearer secret-keenable-not-real');
        expect((init as { redirect?: string })?.redirect).toBe('error');
        const body = JSON.parse(init?.body ?? '{}') as { query?: string; max_results?: number };
        expect(body.query).toBe('kit');
        return {
          ok: true,
          json: async () => ({
            results: [
              { title: 'K', url: 'https://example.com/k', snippet: 'ok' },
              { title: 'skip', url: 'http://insecure.example/', snippet: 'no' },
            ],
          }),
        };
      }),
    );
    const p = payloadOf(await tool.execute({ query: 'kit', limit: 5 }));
    expect(p.engine).toBe('keenable');
    expect(p.count).toBe(1);
    expect((p.results as { url: string }[])[0]!.url).toBe('https://example.com/k');
    expect(JSON.stringify(p)).not.toContain('secret-keenable');
  });

  it('Keenable sans cle (offre gratuite) : /v1/search/public, sans Authorization, avec X-Keenable-Title', async () => {
    process.env.IRIS_WEB_SEARCH_KEENABLE = '1';
    const fetchMock = vi.fn(
      async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
        expect(String(url)).toBe('https://api.keenable.ai/v1/search/public');
        expect(init?.method).toBe('POST');
        expect(init?.headers?.Authorization).toBeUndefined();
        expect(init?.headers?.['X-Keenable-Title']).toBe('iris-mcp-server');
        return {
          ok: true,
          json: async () => ({
            results: [{ title: 'D', url: 'https://example.com/d', description: 'extrait de secours' }],
          }),
        };
      },
    );
    vi.stubGlobal('fetch', fetchMock);
    const p = payloadOf(await tool.execute({ query: 'kit', limit: 3 }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(p.engine).toBe('keenable');
    expect((p.results as { snippet: string }[])[0]!.snippet).toBe('extrait de secours');
  });

  it('Keenable allume : reponse vide = count 0', async () => {
    process.env.IRIS_WEB_SEARCH_KEENABLE = '1';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ results: [] }),
      })),
    );
    const p = payloadOf(await tool.execute({ query: 'rien', limit: 3 }));
    expect(p.engine).toBe('keenable');
    expect(p.count).toBe(0);
  });

  it('Keenable allume : coupure reseau = erreur lisible', async () => {
    process.env.IRIS_WEB_SEARCH_KEENABLE = '1';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } });
      }),
    );
    const r = await tool.execute({ query: 'kit', limit: 2 });
    const text = r.content[0]!.text;
    expect(text).toMatch(/keenable/i);
    expect(text).toMatch(/ENOTFOUND|introuvable|Internet/i);
  });

  it('sans cle : repli DDG', async () => {
    mockFetchJson.mockResolvedValue({
      Heading: 'Test',
      AbstractText: 'Resume',
      AbstractURL: 'https://example.com/a',
      RelatedTopics: [],
    });
    const p = payloadOf(await tool.execute({ query: 'test iris', limit: 3 }));
    expect(p.engine).toBe('duckduckgo-instant-answer');
    expect(p.count).toBeGreaterThanOrEqual(1);
  });

  it('SearXNG loopback : mappe les resultats https', async () => {
    process.env.IRIS_SEARXNG_URL = 'http://127.0.0.1:8080/';
    mockFetchJson.mockResolvedValue({
      results: [
        { title: 'A', url: 'https://example.com/1', content: 'un' },
        { title: 'B', url: 'http://insecure.example/', content: 'skip' },
      ],
    });
    const p = payloadOf(await tool.execute({ query: 'kit', limit: 5 }));
    expect(p.engine).toBe('searxng');
    expect(p.count).toBe(1);
    expect((p.results as { url: string }[])[0]!.url).toBe('https://example.com/1');
  });

  it('Brave : utilise fetch + token (jamais dans la sortie)', async () => {
    process.env.BRAVE_API_KEY = 'secret-test-key-not-real';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) => {
        expect(init?.headers?.['X-Subscription-Token']).toBe('secret-test-key-not-real');
        expect((init as { redirect?: string })?.redirect).toBe('error');
        return {
          ok: true,
          json: async () => ({
            web: {
              results: [{ title: 'Brave hit', url: 'https://example.com/b', description: 'ok' }],
            },
          }),
        };
      }),
    );
    const p = payloadOf(await tool.execute({ query: 'mcp', limit: 3 }));
    expect(p.engine).toBe('brave');
    expect(p.count).toBe(1);
    expect(JSON.stringify(p)).not.toContain('secret-test-key');
  });
});
