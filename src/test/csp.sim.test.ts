// The Content-Security-Policy (vercel.json) and the app's list of allowed
// hosts (app/src/midnight/csp.ts) must agree.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONNECT_SOURCES, connectAllowed } from '../../app/src/midnight/csp.js';

type Header = { key: string; value: string };
const vercel = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8')) as {
  headers: { source: string; headers: Header[] }[];
};
const csp = vercel.headers.find((h) => h.source === '/(.*)')!.headers.find((h) => h.key === 'Content-Security-Policy')!.value;
const directive = (name: string) =>
  csp
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .find(([n]) => n === name)!
    .slice(1);

describe('Content-Security-Policy', () => {
  it('connect-src in vercel.json is the list in csp.ts', () => {
    expect(directive('connect-src')).toEqual(["'self'", ...CONNECT_SOURCES]);
  });

  it('allows no inline script and no eval, only WebAssembly', () => {
    expect(directive('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(directive('object-src')).toEqual(["'none'"]);
    expect(directive('base-uri')).toEqual(["'none'"]);
    expect(directive('frame-ancestors')).toEqual(["'none'"]);
  });

  it('index.html has no inline script', () => {
    const html = readFileSync(new URL('../../app/index.html', import.meta.url), 'utf8');
    for (const tag of html.match(/<script[^>]*>/g) ?? []) expect(tag).toMatch(/\ssrc=/);
  });

  it.each([
    ['http://127.0.0.1:6300', true],
    ['http://localhost:6300', true],
    ['ws://127.0.0.1:8088/api/v4/graphql/ws', true],
    ['https://indexer.preview.midnight.network/api/v4/graphql', true],
    ['wss://indexer.preview.midnight.network/api/v4/graphql/ws', true],
    ['https://midnight-preprod.blockfrost.io/api/v0?project_id=x', true],
    ['http://indexer.preview.midnight.network/api/v4/graphql', false],
    ['https://midnight.network.example.com/', false],
    ['https://proof.example.com:6300', false],
    ['http://[::1]:6300', false],
    ['not a url', false],
  ])('connectAllowed(%s) is %s', (url, ok) => {
    expect(connectAllowed(url)).toBe(ok);
  });
});
