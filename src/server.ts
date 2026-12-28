import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { handleApiRequest } from './api/routes.ts';
import { loadConfig, type AppConfig } from './config.ts';
import { openDatabase } from './db/database.ts';
import { seedDatabaseIfEmpty } from './db/seed.ts';
import { sendError, setSecurityHeaders } from './lib/http.ts';

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function serveStatic(
  publicDir: string,
  pathname: string,
  res: http.ServerResponse,
): void {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.statusCode = 400;
    res.end('Bad Request');
    return;
  }
  if (decoded.includes('\0') || decoded.split('/').includes('..')) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }
  const safePath = decoded === '/' ? '/index.html' : decoded;
  const resolved = path.resolve(publicDir, '.' + path.normalize(safePath));
  const root = path.resolve(publicDir);

  if (!resolved.startsWith(root + path.sep) && resolved !== root) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  let target = resolved;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // SPA fallback for extension-less routes
    if (!path.extname(safePath)) {
      target = path.join(root, 'index.html');
    } else {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
  }

  const ext = path.extname(target).toLowerCase();
  const mime = STATIC_MIME[ext] || 'application/octet-stream';
  const content = fs.readFileSync(target);
  setSecurityHeaders(res);
  res.statusCode = 200;
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Length', String(content.length));
  res.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : 'public, max-age=300');
  res.end(content);
}

export interface DerivServer {
  server: http.Server;
  db: DatabaseSync;
  config: AppConfig;
  close: () => Promise<void>;
}

export function createDerivServer(overrides: Partial<AppConfig> = {}): DerivServer {
  const config = loadConfig(overrides);
  const db = openDatabase(config.dbPath);

  if (config.autoSeedDemo) {
    seedDatabaseIfEmpty(db, config.uploadDir);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || `${config.host}:${config.port}`;
      const url = new URL(req.url || '/', `http://${host}`);

      if (url.pathname.startsWith('/api/')) {
        await handleApiRequest(req, res, db, config, url);
        return;
      }

      if ((req.method || 'GET').toUpperCase() !== 'GET' && req.method !== 'HEAD') {
        res.statusCode = 405;
        res.end('Method Not Allowed');
        return;
      }

      const rawPathname = (req.url || '/').split('?')[0];
      serveStatic(config.publicDir, rawPathname, res);
    } catch (err) {
      sendError(res, err);
    }
  });

  return {
    server,
    db,
    config,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          try {
            db.close();
          } catch {
            // already closed
          }
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}

// Run when invoked directly
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  const app = createDerivServer();
  app.server.listen(app.config.port, app.config.host, () => {
    console.log(`\n  Deriv is running at http://${app.config.host}:${app.config.port}`);
    console.log('  Tagline: Every step checked. Every mark earned.');
    console.log(`  Database: ${app.config.dbPath}`);
    console.log(`  Uploads:  ${app.config.uploadDir}\n`);
  });

  const shutdown = () => {
    app.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
