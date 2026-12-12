// Board assincrono: serve o frontend e le/escreve board.excalidraw em disco.
// GET  /healthz   -> 200 ok
// GET  /api/board -> cena atual (+ ETag = hash do arquivo, no-store)
// HEAD /api/board -> so o ETag (aviso de aba velha)
// PUT  /api/board -> salva; If-Match obrigatorio (428 sem, 409 se mudou)
// Todos os clientes (Samuel, Muse, agy) escrevem via API; so este
// processo escreve no arquivo, que o git versiona por fora.
import { createServer } from 'node:http';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EMPTY_BOARD = JSON.stringify({
  type: 'excalidraw',
  version: 2,
  source: 'board-assincrono',
  elements: [],
  appState: {},
  files: {},
});

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

export function computeEtag(content) {
  return '"' + createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16) + '"';
}

function isValidBoardPayload(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  if (!Array.isArray(parsed.elements)) return false;
  if (parsed.files !== undefined && (!parsed.files || typeof parsed.files !== 'object' || Array.isArray(parsed.files))) {
    return false;
  }
  return true;
}

export function createBoardServer({
  boardFile = process.env.BOARD_FILE || '/data/board.excalidraw',
  distDir = resolve(dirname(fileURLToPath(import.meta.url)), 'dist'),
  maxBody = 10 * 1024 * 1024,
} = {}) {
  const resolvedDist = resolve(distDir);
  let queue = Promise.resolve();
  const withLock = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.then(() => undefined, () => undefined);
    return next;
  };

  async function readBoard() {
    try {
      return await readFile(boardFile, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return EMPTY_BOARD;
      throw err;
    }
  }

  async function atomicWriteBoard(body) {
    await mkdir(dirname(boardFile), { recursive: true });
    const tmp = `${boardFile}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, body, 'utf8');
      await rename(tmp, boardFile);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw err;
    }
  }

  return createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      const url = new URL(rawUrl, 'http://localhost');

      if (url.pathname === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(req.method === 'HEAD' ? undefined : 'ok');
      }

      if (url.pathname === '/api/board') {
        if (req.method === 'GET' || req.method === 'HEAD') {
          const body = await readBoard();
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            ETag: computeEtag(body),
            'Cache-Control': 'no-store',
          });
          return res.end(req.method === 'HEAD' ? undefined : body);
        }

        if (req.method === 'PUT') {
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > maxBody) {
              res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
              return res.end('payload grande demais');
            }
            chunks.push(chunk);
          }

          const body = Buffer.concat(chunks).toString('utf8');
          let parsed;
          try {
            parsed = JSON.parse(body);
          } catch {
            res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('JSON invalido');
          }

          if (!isValidBoardPayload(parsed)) {
            res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('schema invalido: campo elements (array) obrigatorio');
          }

          return await withLock(async () => {
            const ifMatch = req.headers['if-match'];
            if (!ifMatch) {
              res.writeHead(428, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
              return res.end('If-Match obrigatorio');
            }

            const current = await readBoard();
            const currentEtag = computeEtag(current);
            if (ifMatch !== currentEtag) {
              res.writeHead(409, {
                'Content-Type': 'text/plain; charset=utf-8',
                ETag: currentEtag,
                'Cache-Control': 'no-store',
              });
              return res.end('conflito: board mudou por fora');
            }

            await atomicWriteBoard(body);
            res.writeHead(200, {
              'Content-Type': 'text/plain; charset=utf-8',
              ETag: computeEtag(body),
              'Cache-Control': 'no-store',
            });
            return res.end('ok');
          });
        }

        res.writeHead(405, { Allow: 'GET, HEAD, PUT', 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('metodo nao permitido');
      }

      if (url.pathname.startsWith('/api/')) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('nao encontrado');
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('metodo nao permitido');
      }

      let decodedPath;
      try {
        decodedPath = decodeURIComponent(rawUrl.split('?')[0]);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('URL invalida');
      }

      const relPath = decodedPath === '/' ? '/index.html' : decodedPath;
      const file = resolve(resolvedDist, '.' + relPath);
      if (file !== resolvedDist && !file.startsWith(resolvedDist + sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('proibido');
      }

      try {
        const st = await stat(file);
        if (!st.isFile()) throw new Error('nao e arquivo');
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
        return res.end(req.method === 'HEAD' ? undefined : await readFile(file));
      } catch {
        const indexPath = join(resolvedDist, 'index.html');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(req.method === 'HEAD' ? undefined : await readFile(indexPath));
      }
    } catch (err) {
      console.error(err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('erro interno');
      }
      res.end();
    }
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const PORT = Number(process.env.PORT || 8080);
  const BOARD = process.env.BOARD_FILE || '/data/board.excalidraw';
  createBoardServer({ boardFile: BOARD }).listen(PORT, () => {
    console.log(`board em :${PORT} arquivo ${BOARD}`);
  });
}
