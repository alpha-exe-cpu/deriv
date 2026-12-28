import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { onRequest } from '../functions/api/[[path]].ts';
import type { CloudflareEnv, D1Database, D1PreparedStatement, R2Bucket } from '../functions/_lib/types.ts';
import worker from '../worker.ts';

const TINY_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const TINY_JPEG_DATA_URL = `data:image/jpeg;base64,${TINY_JPEG_B64}`;

function createMockD1(): D1Database {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');

  const wrap = (sql: string, bound: unknown[] = []): D1PreparedStatement => ({
    bind(...values: unknown[]) {
      return wrap(sql, values);
    },
    async all<T = Record<string, unknown>>() {
      const results = raw.prepare(sql).all(...(bound as never[])) as T[];
      return { results, success: true, meta: {} };
    },
    async first<T = Record<string, unknown>>() {
      const row = raw.prepare(sql).get(...(bound as never[])) as T | undefined;
      return row ?? null;
    },
    async run() {
      const res = raw.prepare(sql).run(...(bound as never[]));
      return { results: [], success: true, meta: { changes: Number(res.changes) } };
    },
  });

  return {
    prepare(query: string) {
      return wrap(query);
    },
    async batch(statements: D1PreparedStatement[]) {
      const out = [];
      for (const s of statements) out.push(await s.run());
      return out;
    },
  };
}

function createMockR2(): R2Bucket {
  const store = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  return {
    async put(key, value, options) {
      const bytes =
        value instanceof Uint8Array
          ? value
          : typeof value === 'string'
            ? new TextEncoder().encode(value)
            : new Uint8Array(value);
      store.set(key, { bytes, contentType: options?.httpMetadata?.contentType });
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        httpMetadata: { contentType: entry.contentType },
        async arrayBuffer() {
          return entry.bytes.buffer.slice(
            entry.bytes.byteOffset,
            entry.bytes.byteOffset + entry.bytes.byteLength,
          );
        },
      };
    },
  };
}

async function call(
  env: CloudflareEnv,
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {},
) {
  const headers = new Headers();
  if (opts.token) headers.set('Authorization', `Bearer ${opts.token}`);
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(opts.body);
  }
  const req = new Request(`https://deriv.pages.dev${path}`, {
    method: opts.method || 'GET',
    headers,
    body,
  });
  const res = await onRequest({ request: req, env });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.arrayBuffer();
  return { status: res.status, headers: res.headers, data };
}

describe('Cloudflare Pages Functions (D1 + R2 / D1-only fallback)', () => {
  it('returns clear 503 when D1 binding is missing', async () => {
    const health = await call({}, '/api/v1/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.d1Configured, false);

    const me = await call({}, '/api/v1/auth/me');
    assert.equal(me.status, 503);
    assert.equal(me.data.code, 'missing_d1');
  });

  it('runs complete flow with D1 + R2 bindings including auto-schema, auto-seed, and PDF export', async () => {
    const env: CloudflareEnv = {
      DB: createMockD1(),
      UPLOADS: createMockR2(),
      AUTO_SEED_DEMO: 'true',
    };

    const health = await call(env, '/api/v1/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.storage, 'r2');

    const tLogin = await call(env, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'teacher@deriv.local', password: 'deriv123' },
    });
    assert.equal(tLogin.status, 200);
    assert.ok(tLogin.headers.get('set-cookie')?.includes('Secure'));
    const teacherToken = tLogin.data.token;

    const sLogin = await call(env, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'aarav@deriv.local', password: 'deriv123' },
    });
    assert.equal(sLogin.status, 200);
    const studentToken = sLogin.data.token;

    const sub = await call(env, '/api/v1/submissions/sub_aarav_quad', { token: studentToken });
    assert.equal(sub.status, 200);
    assert.equal(sub.data.pages.length, 1);

    const svgRes = await call(env, `/api/v1/files/${sub.data.pages[0].file_id}`, {
      token: studentToken,
    });
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml');

    const pdfRes = await call(env, '/api/v1/submissions/sub_aarav_quad/export-pdf', {
      method: 'POST',
      token: studentToken,
      body: { pages: [TINY_JPEG_DATA_URL] },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.ok(new TextDecoder().decode(new Uint8Array(pdfRes.data).slice(0, 8)).startsWith('%PDF-1.4'));

    const dDash = await call(env, '/api/v1/dashboard/teacher', { token: teacherToken });
    assert.equal(dDash.status, 200);
    assert.equal(dDash.data.summary.pendingCopies, 2);
  });

  it('works cleanly with D1 only (no R2 bucket bound)', async () => {
    const env: CloudflareEnv = {
      DB: createMockD1(),
      AUTO_SEED_DEMO: 'true',
    };

    const health = await call(env, '/api/v1/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.storage, 'd1-fallback');

    const sLogin = await call(env, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'aarav@deriv.local', password: 'deriv123' },
    });
    assert.equal(sLogin.status, 200);
    const token = sLogin.data.token;

    const up = await call(env, '/api/v1/assignments/asg_calc_01/submissions', {
      method: 'POST',
      token,
      body: {
        studentNote: 'Uploaded without R2!',
        pages: [{ name: 'p1.jpg', dataUrl: TINY_JPEG_DATA_URL }],
      },
    });
    assert.equal(up.status, 201);

    const sub = await call(env, `/api/v1/submissions/${up.data.submission.id}`, { token });
    assert.equal(sub.status, 200);

    const fileRes = await call(env, `/api/v1/files/${sub.data.pages[0].file_id}`, { token });
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get('content-type'), 'image/jpeg');
  });

  it('routes /api/* and static assets cleanly through worker.ts', async () => {
    const mockAssets = {
      async fetch() {
        return new Response('<html>Deriv</html>', { headers: { 'Content-Type': 'text/html' } });
      },
    };
    const apiRes = await worker.fetch(new Request('https://deriv.workers.dev/api/v1/health'), {
      ASSETS: mockAssets,
    });
    assert.equal(apiRes.status, 200);
    const apiJson = await apiRes.json();
    assert.equal(apiJson.service, 'deriv');

    const htmlRes = await worker.fetch(new Request('https://deriv.workers.dev/'), {
      ASSETS: mockAssets,
    });
    assert.equal(htmlRes.status, 200);
    assert.ok((await htmlRes.text()).includes('Deriv'));
  });
});
