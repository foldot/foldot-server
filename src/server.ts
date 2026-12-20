import { createServer, type IncomingMessage } from 'node:http';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { LoroDoc } from 'loro-crdt';
import { WebSocketServer, WebSocket } from 'ws';

const limit = 16 * 1024 * 1024;
const newKey = () => randomBytes(24).toString('hex');

// Every document has one edit capability. Keep it out of URLs and access logs.
export function createService(file: string, origin?: string) {
  const db = new DatabaseSync(file);
  db.exec(
    'PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, body BLOB NOT NULL)',
  );
  const insert = db.prepare('INSERT INTO rooms (id,body) VALUES (?,?)');
  const get = db.prepare('SELECT body FROM rooms WHERE id=?');
  const save = db.prepare('UPDATE rooms SET body=? WHERE id=?');
  const clients = new Map<WebSocket, string>();
  const allowed = (req: IncomingMessage) =>
    !req.headers.origin ||
    (origin
      ? req.headers.origin === origin
      : ['http://', 'https://'].some((s) => req.headers.origin === s + req.headers.host));
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/health' && req.method === 'GET') return res.end('ok');
    if (req.url !== '/rooms' || req.method !== 'POST') return res.writeHead(404).end();
    if (!allowed(req)) return res.writeHead(403).end();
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
        if (
          !size ||
          doc.import(Buffer.concat(chunks)).pending?.size ||
          doc.getMap('meta').get('version') !== 1
        )
          throw Error();
        const body = doc.export({ mode: 'snapshot' });
        if (body.byteLength > limit) return res.writeHead(413).end();
        const room = newKey();
        insert.run(room, body);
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
      clients.delete(ws);
    });
    ws.on('message', (data: Buffer, binary) => {
      const room = clients.get(ws);
      if (!room) {
        const id = data.toString();
        const row = !binary && /^[a-f0-9]{48}$/.test(id) && get.get(id);
        if (!row) return ws.close(1008);
        clearTimeout(timeout);
        clients.set(ws, id);
        return ws.send(row.body as Uint8Array);
      }
      if (!binary) return ws.close(1003);
      const doc = new LoroDoc();
      try {
        doc.import(get.get(room)!.body as Uint8Array);
        const changes = doc.import(data);
        if (changes.pending?.size || doc.getMap('meta').get('version') !== 1) return ws.close(1008);
        if (changes.success.size) {
          const body = doc.export({ mode: 'snapshot' });
          if (body.length > limit) return ws.close(1009);
          save.run(body, room);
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
        doc.free();
      }
    });
  });
  server.on('close', () => {
    wss.close();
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
