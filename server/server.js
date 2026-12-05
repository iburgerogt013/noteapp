#!/usr/bin/env node
// Notitiekluis – kleine server zonder afhankelijkheden.
//
//  1. Serveert de app (map ../app) zodat je hem lokaal of op je eigen server kunt draaien.
//  2. Optioneel "doorgeefluik" (relay) op /v1/…: geeft kortstondig versleutelde
//     verbindingsberichten door zodat apparaten elkaar automatisch vinden.
//     Er wordt NIETS opgeslagen en notities komen hier nooit langs.
//
// Gebruik:   node server/server.js [--port 8080] [--no-static] [--host 0.0.0.0]

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const PORT = Number(process.env.PORT || arg('port', 8080));
const HOST = process.env.HOST || arg('host', '0.0.0.0');
const STATIC = !args.includes('--no-static');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'app');

const MAX_BODY = 32 * 1024;
const MAX_PEERS_PER_ROOM = 32;
const MAX_ROOMS = 10000;
const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

/** room -> Map(peer -> response) */
const rooms = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
}

function json(res, status, obj) {
  cors(res);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('te groot'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sse(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function handleEvents(req, res, room, url) {
  const peer = url.searchParams.get('peer') || '';
  if (!ID_RE.test(room) || !ID_RE.test(peer)) return json(res, 400, { error: 'ongeldig' });
  if (!rooms.has(room) && rooms.size >= MAX_ROOMS) return json(res, 503, { error: 'vol' });
  const peers = rooms.get(room) || new Map();
  if (!peers.has(peer) && peers.size >= MAX_PEERS_PER_ROOM) return json(res, 503, { error: 'kamer vol' });
  rooms.set(room, peers);
  peers.get(peer)?.end();
  cors(res);
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  peers.set(peer, res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    if (peers.get(peer) === res) peers.delete(peer);
    if (!peers.size) rooms.delete(room);
  });
}

async function handleSend(req, res, room) {
  if (!ID_RE.test(room)) return json(res, 400, { error: 'ongeldig' });
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return json(res, 400, { error: 'ongeldig' });
  }
  const { from, to, data } = body || {};
  if (!ID_RE.test(from || '') || typeof data !== 'string' || (to && !ID_RE.test(to))) {
    return json(res, 400, { error: 'ongeldig' });
  }
  const peers = rooms.get(room);
  let delivered = 0;
  if (peers) {
    for (const [id, stream] of peers) {
      if (id === from || (to && id !== to)) continue;
      sse(stream, { from, data });
      delivered++;
    }
  }
  return json(res, 200, { delivered });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(ROOT, `.${rel}`);
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end();
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Niet gevonden');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const m = url.pathname.match(/^\/v1\/rooms\/([^/]+)\/(events|send)$/);
  if (req.method === 'OPTIONS') {
    cors(res);
    res.writeHead(204).end();
    return;
  }
  if (url.pathname === '/v1/health') return json(res, 200, { ok: true, app: 'notitiekluis-relay', rooms: rooms.size });
  if (m && m[2] === 'events' && req.method === 'GET') return handleEvents(req, res, m[1], url);
  if (m && m[2] === 'send' && req.method === 'POST') return handleSend(req, res, m[1]);
  if (STATIC && (req.method === 'GET' || req.method === 'HEAD')) return serveStatic(req, res, url);
  res.writeHead(404).end();
});

server.listen(PORT, HOST, () => {
  console.log(`Notitiekluis draait op http://localhost:${PORT}${STATIC ? '' : ' (alleen doorgeefluik)'}`);
  console.log(`Doorgeefluik: http://localhost:${PORT}/v1/health`);
});
