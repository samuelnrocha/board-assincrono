import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBoardServer, computeEtag, EMPTY_BOARD } from './server.mjs';

async function startTestServer(maxBody = 1024 * 1024) {
  const root = await mkdtemp(join(tmpdir(), 'board-test-'));
  const distDir = join(root, 'dist');
  const boardFile = join(root, 'data', 'board.excalidraw');
  await mkdir(distDir, { recursive: true });
  await writeFile(join(distDir, 'index.html'), '<!doctype html><h1>ok</h1>', 'utf8');
  await writeFile(join(distDir, 'app.js'), 'console.log("ok");', 'utf8');

  const server = createBoardServer({ boardFile, distDir, maxBody });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    boardFile,
    async close() {
      await new Promise((res) => server.close(res));
      await rm(root, { recursive: true, force: true });
    },
  };
}

function rawHttpRequest(port, path) {
  return new Promise((resolveReq, rejectReq) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolveReq({ status: res.statusCode, body: data }));
    });
    req.on('error', rejectReq);
    req.end();
  });
}

test('healthz, GET e HEAD iniciais retornam EMPTY_BOARD e no-store', async () => {
  const ctx = await startTestServer();
  try {
    const h = await fetch(`${ctx.baseUrl}/healthz`);
    assert.equal(h.status, 200);
    assert.equal(await h.text(), 'ok');

    const getRes = await fetch(`${ctx.baseUrl}/api/board`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get('cache-control'), 'no-store');
    assert.equal(getRes.headers.get('etag'), computeEtag(EMPTY_BOARD));
    assert.equal(await getRes.text(), EMPTY_BOARD);

    const headRes = await fetch(`${ctx.baseUrl}/api/board`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('etag'), computeEtag(EMPTY_BOARD));
    assert.equal(await headRes.text(), '');
  } finally {
    await ctx.close();
  }
});

test('PUT exige If-Match (428), rejeita conflito (409), valida JSON/schema (400) e limite (413)', async () => {
  const ctx = await startTestServer(256);
  try {
    const valid = JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: '1' }], files: {} });

    const noIfMatch = await fetch(`${ctx.baseUrl}/api/board`, { method: 'PUT', body: valid });
    assert.equal(noIfMatch.status, 428);

    const badJson = await fetch(`${ctx.baseUrl}/api/board`, {
      method: 'PUT',
      headers: { 'If-Match': computeEtag(EMPTY_BOARD) },
      body: '{ quebrado',
    });
    assert.equal(badJson.status, 400);

    const badSchema = await fetch(`${ctx.baseUrl}/api/board`, {
      method: 'PUT',
      headers: { 'If-Match': computeEtag(EMPTY_BOARD) },
      body: JSON.stringify({ hello: 'world' }),
    });
    assert.equal(badSchema.status, 400);

    const wrongEtag = await fetch(`${ctx.baseUrl}/api/board`, {
      method: 'PUT',
      headers: { 'If-Match': '"deadbeef"' },
      body: valid,
    });
    assert.equal(wrongEtag.status, 409);
    assert.equal(wrongEtag.headers.get('etag'), computeEtag(EMPTY_BOARD));

    const tooLarge = await fetch(`${ctx.baseUrl}/api/board`, {
      method: 'PUT',
      headers: { 'If-Match': computeEtag(EMPTY_BOARD) },
      body: JSON.stringify({ elements: ['x'.repeat(400)] }),
    });
    assert.equal(tooLarge.status, 413);
  } finally {
    await ctx.close();
  }
});

test('PUT valido persiste UTF-8 multibyte atomicamente e serializa concorrencia', async () => {
  const ctx = await startTestServer();
  try {
    const initialEtag = computeEtag(EMPTY_BOARD);
    const payloadA = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      elements: [{ id: 'a', text: 'Atenção: edição com acentuação e foguete 🚀' }],
      files: {},
    });
    const payloadB = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      elements: [{ id: 'b', text: 'Concorrente' }],
      files: {},
    });

    const [resA, resB] = await Promise.all([
      fetch(`${ctx.baseUrl}/api/board`, {
        method: 'PUT',
        headers: { 'If-Match': initialEtag },
        body: payloadA,
      }),
      fetch(`${ctx.baseUrl}/api/board`, {
        method: 'PUT',
        headers: { 'If-Match': initialEtag },
        body: payloadB,
      }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    const winnerPayload = resA.status === 200 ? payloadA : payloadB;
    const saved = await readFile(ctx.boardFile, 'utf8');
    assert.equal(saved, winnerPayload);

    // Verifica round-trip UTF-8 se A venceu, ou grava A em seguida
    if (resA.status !== 200) {
      const winnerEtag = resB.headers.get('etag');
      const r2 = await fetch(`${ctx.baseUrl}/api/board`, {
        method: 'PUT',
        headers: { 'If-Match': winnerEtag },
        body: payloadA,
      });
      assert.equal(r2.status, 200);
      assert.equal(await readFile(ctx.boardFile, 'utf8'), payloadA);
    }
  } finally {
    await ctx.close();
  }
});

test('static server bloqueia path traversal (403) e /api/* desconhecido retorna 404/405', async () => {
  const ctx = await startTestServer();
  try {
    const traversal = await rawHttpRequest(ctx.port, '/../../etc/passwd');
    assert.equal(traversal.status, 403);

    const api404 = await fetch(`${ctx.baseUrl}/api/outro`);
    assert.equal(api404.status, 404);

    const api405 = await fetch(`${ctx.baseUrl}/api/board`, { method: 'POST' });
    assert.equal(api405.status, 405);
  } finally {
    await ctx.close();
  }
});
