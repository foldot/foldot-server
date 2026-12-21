import { voting } from './votes.js';
import { timers } from './timers.js';
import { roomVersions } from './versions.js';
import { viewLinks, viewPayload } from './views.js';
import { storage } from './store.js';
import { createServer, type IncomingMessage } from 'node:http';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { LoroDoc } from 'loro-crdt';
import { WebSocketServer, WebSocket } from 'ws';

const limit = 16 * 1024 * 1024;
const newKey = () => randomBytes(24).toString('hex');

function isBoard(doc: LoroDoc) {
  const meta = doc.getMap('meta');
  try {
    return meta.get('version') === 1;
  } finally {
    meta.free();
  }
}

// Every document has one edit capability. Keep it out of URLs and access logs.
export function createService(file: string, origin?: string) {
  const db = new DatabaseSync(file);
  const store = storage(db);
  const links = viewLinks(db);
  const versions = roomVersions(db, store);
  const viewers = new Map<WebSocket, string>();
  const sendView = (room: string) => {
    let payload: string | undefined;
    for (const [client, id] of viewers) {
      if (id !== room || client.readyState !== WebSocket.OPEN) continue;
      if (client.bufferedAmount > limit) {
        client.terminate();
        continue;
      }
      try {
        payload ??= viewPayload(store.read(room)!.data);
        client.send(payload);
      } catch {
        client.close(1011);
      }
    }
  };
  const clients = new Map<WebSocket, string>();
  // Only retain active, committed replicas. Remove a document while importing
  // so every early return discards the speculative state in finally.
  const active = new Map<string, { doc: LoroDoc; bytes: number }>();
  let retained = 0;
  function take(key: string) {
    const entry = active.get(key);
    if (entry) {
      active.delete(key);
      retained -= entry.bytes;
    }
    return entry?.doc;
  }
  function keep(key: string, doc: LoroDoc, bytes: number) {
    while (active.size && (active.size >= 8 || retained + bytes > 32 * 1024 * 1024)) {
      take(active.keys().next().value!)?.free();
    }
    active.set(key, { doc, bytes });
    retained += bytes;
  }
  const clocks = timers();
  const votes = voting((room) => store.read(room)?.data);
  type Broadcast = { x: number; y: number; width: number; height: number };
  type Pointer = { page: string; x: number; y: number; view?: Broadcast; quiet?: boolean; name?: string };
  const cursors = new Map<
    WebSocket,
    { id: string; last: number; current?: Pointer; pending?: Pointer; timer?: ReturnType<typeof setTimeout> }
  >();
  function relay(sender: WebSocket, cursor: Pointer | null) {
    const state = cursors.get(sender);
    if (!state) return;
    clearTimeout(state.timer);
    state.pending = undefined;
    state.timer = undefined;
    state.last = cursor ? Date.now() : 0;
    state.current = cursor?.view ? cursor : undefined;
    const message = JSON.stringify({ id: state.id, cursor });
    for (const peer of cursors.keys()) {
      if (
        peer !== sender &&
        clients.get(peer) === clients.get(sender) &&
        peer.readyState === WebSocket.OPEN &&
        peer.bufferedAmount < limit
      )
        peer.send(message);
    }
  }
  const allowed = (req: IncomingMessage) =>
    !req.headers.origin ||
    (origin
      ? req.headers.origin === origin
      : ['http://', 'https://'].some((s) => req.headers.origin === s + req.headers.host));
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/health' && req.method === 'GET') return res.end('ok');
    if (!['/rooms', '/views', '/versions'].includes(req.url ?? '') || req.method !== 'POST')
      return res.writeHead(404).end();
    if (!allowed(req)) return res.writeHead(403).end();
    if (req.url === '/views' || req.url === '/versions') {
      if (req.headers['content-type'] !== 'application/json') return res.writeHead(415).end();
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > 1024) {
          if (!res.writableEnded) res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      });
      req.on('error', () => res.destroy());
      req.on('end', () => {
        if (res.writableEnded) return;
        try {
          const { room, action, id, name } = JSON.parse(Buffer.concat(chunks).toString());
          if (typeof room !== 'string' || !/^[a-f0-9]{48}$/.test(room) || !store.load(room))
            return res.writeHead(404).end();
          if (req.url === '/versions') {
            res.setHeader('Content-Type', 'application/json');
            if (action === 'list') return res.end(JSON.stringify(versions.list(room)));
            if (action === 'save' && typeof name === 'string' && name.trim() && name.length <= 100) {
              const result = versions.save(room, name.trim());
              return res.writeHead(201).end(JSON.stringify(result));
            }
            if (action === 'read' && typeof id === 'string') {
              const graph = versions.read(room, id);
              return graph ? res.end(graph) : res.writeHead(404).end();
            }
            return res.writeHead(400).end();
          }
          if (action === 'enable')
            return res
              .writeHead(200, { 'Content-Type': 'application/json' })
              .end(JSON.stringify({ view: links.enable(room) }));
          if (action !== 'revoke') return res.writeHead(400).end();
          links.revoke(room);
          for (const [viewer, key] of viewers)
            if (key === room) {
              viewers.delete(viewer);
              viewer.close(1008);
            }
          res.writeHead(204).end();
        } catch {
          res.writeHead(400).end();
        }
      });
      return;
    }
    if (req.headers['content-type'] !== 'application/octet-stream') return res.writeHead(415).end();
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (b: Buffer) => {
      size += b.length;
      if (size <= limit) chunks.push(b);
      else if (!res.writableEnded) res.writeHead(413).end();
    });
    req.on('error', () => res.destroy());
    req.on('end', () => {
      if (res.writableEnded) return;
      const doc = new LoroDoc();
      try {
        if (!size || doc.import(Buffer.concat(chunks)).pending?.size || !isBoard(doc)) throw Error();
        const body = doc.export({ mode: 'snapshot' });
        if (body.byteLength > limit) return res.writeHead(413).end();
        const room = newKey();
        store.write(room, body, doc, true);
        res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ room }));
      } catch {
        res.writeHead(400).end();
      } finally {
        doc.free();
      }
    });
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: limit, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/sync' || !allowed(req)) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  // A single SQLite writer serializes commits. Never relay an uncommitted edit.
  wss.on('connection', (ws) => {
    const timeout = setTimeout(() => ws.close(1008), 5000);
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(timeout);
      if (cursors.has(ws)) {
        relay(ws, null);
        cursors.delete(ws);
      }
      viewers.delete(ws);
      const room = clients.get(ws);
      if (room) {
        clocks.leave(room, ws);
        votes.leave(room, ws);
      }
      clients.delete(ws);
      if (room && ![...clients.values()].includes(room)) take(room)?.free();
    });
    ws.on('message', (data: Buffer, binary) => {
      if (viewers.has(ws)) return ws.close(1008);
      const room = clients.get(ws);
      if (!room) {
        if (binary || data.length > 64) return ws.close(1008);
        const id = data.toString();
        if (/^view:[a-f0-9]{48}$/.test(id)) {
          try {
            const room = links.resolve(id.slice(5));
            if (!room) return ws.close(1008);
            const payload = viewPayload(store.read(room)!.data);
            clearTimeout(timeout);
            viewers.set(ws, room);
            return ws.send(payload);
          } catch {
            return ws.close(1011);
          }
        }
        let row;
        try {
          row = !binary && /^[a-f0-9]{48}$/.test(id) && store.load(id);
        } catch {
          return ws.close(1011);
        }
        if (!row) return ws.close(1008);
        clearTimeout(timeout);
        clients.set(ws, id);
        return ws.send(row);
      }
      if (!binary) {
        if (data.length > 512) return ws.close(1009);
        const text = data.toString();
        if (text.startsWith('votes:')) {
          votes.join(room, ws, text.slice(6));
          return;
        }
        if (text.startsWith('{"ballot":')) {
          try {
            votes.act(room, ws, JSON.parse(text).ballot);
          } catch {
            ws.close(1007);
          }
          return;
        }
        if (text === 'timers') {
          clocks.join(room, ws);
          return;
        }
        if (text.startsWith('{"timer":')) {
          try {
            clocks.command(room, ws, JSON.parse(text).timer);
          } catch {
            ws.close(1007);
          }
          return;
        }
        const peer = cursors.get(ws);
        if (!peer) {
          if (data.toString() !== 'cursors') return ws.close(1003);
          for (const [client, peer] of cursors)
            if (clients.get(client) === room && peer.current)
              ws.send(JSON.stringify({ id: peer.id, cursor: peer.current }));
          cursors.set(ws, { id: randomBytes(8).toString('hex'), last: 0 });
          return;
        }
        try {
          const p = JSON.parse(data.toString());
          if (p === null) {
            relay(ws, null);
            return;
          }
          if (
            typeof p.page !== 'string' ||
            !/^[\w.:-]{1,128}$/.test(p.page) ||
            ![p.x, p.y].every((v) => Number.isFinite(v) && Math.abs(v) < 1e8)
          )
            return ws.close(1007);
          let view: Broadcast | undefined;
          if (p.view) {
            const { x, y, width, height } = p.view;
            if (
              ![x, y, width, height].every((v) => Number.isFinite(v) && Math.abs(v) < 1e8) ||
              width <= 0 ||
              height <= 0
            )
              return ws.close(1007);
            view = { x, y, width, height };
          }
          const name =
            typeof p.name === 'string' &&
            p.name.length <= 32 &&
            !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(p.name)
              ? p.name.trim() || undefined
              : undefined;
          const next = {
            page: p.page,
            name,
            x: p.x,
            y: p.y,
            view,
            quiet: p.quiet === true ? true : undefined,
          };
          // Input can arrive in a burst even when the client sent events 50 ms apart.
          // Never leave peers pointing at the first position in that burst.
          const remaining = 25 - (Date.now() - peer.last);
          if (remaining <= 0 || !!peer.current !== !!view) relay(ws, next);
          else {
            peer.pending = next;
            peer.timer ??= setTimeout(() => {
              if (peer.pending && ws.readyState === WebSocket.OPEN) relay(ws, peer.pending);
            }, remaining);
          }
        } catch {
          ws.close(1007);
        }
        return;
      }
      const cached = take(room);
      const doc = cached ?? new LoroDoc();
      let committed = false;
      try {
        if (!cached) doc.import(store.load(room)!);
        const previous = doc.frontiers();
        const changes = doc.import(data);
        if (changes.pending?.size || !isBoard(doc)) return ws.close(1008);
        if (changes.success.size) {
          const body = doc.export({ mode: 'snapshot' });
          if (body.length > limit) return ws.close(1009);
          store.write(room, body, doc, false, previous);
          keep(room, doc, body.length);
          committed = true;
          sendView(room);
          for (const [client, key] of clients)
            if (client !== ws && key === room && client.readyState === WebSocket.OPEN) {
              if (client.bufferedAmount > limit) client.terminate();
              else client.send(data);
            }
        }
        ws.send('saved');
      } catch {
        ws.close(1007);
      } finally {
        if (!committed) doc.free();
      }
    });
  });
  server.on('close', () => {
    wss.close();
    for (const room of active.keys()) take(room)?.free();
    db.close();
  });
  return {
    server,
    close: () => {
      for (const ws of wss.clients) ws.terminate();
      server.close();
    },
  };
}
