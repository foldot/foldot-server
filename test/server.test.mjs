import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoroDoc } from 'loro-crdt';
import { WebSocket } from 'ws';
import { createService } from '../dist/server.js';

async function listen(file = ':memory:') {
  const app = createService(file);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const host = '127.0.0.1:' + app.server.address().port;
  return {
    url: 'http://' + host,
    sync: 'ws://' + host + '/sync',
    close: async () => {
      const p = once(app.server, 'close');
      app.close();
      await p;
    },
  };
}
function seed() {
  const doc = new LoroDoc();
  doc.getMap('meta').set('version', 1);
  return doc;
}
const create = (app, body, headers = {}) =>
  fetch(app.url + '/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', ...headers },
    body,
  });
async function connect(app, room) {
  const client = new WebSocket(app.sync);
  await once(client, 'open');
  const msg = once(client, 'message');
  client.send(room);
  const doc = new LoroDoc();
  doc.import((await msg)[0]);
  return { client, doc };
}
test('reject invalid documents, unrecognized origins and unknown rooms', async (t) => {
  const app = await listen();
  t.after(app.close);
  assert.equal(await (await fetch(app.url + '/health')).text(), 'ok');
  assert.equal((await create(app, 'garbage')).status, 400);
  assert.equal(
    (await create(app, seed().export({ mode: 'snapshot' }), { origin: 'https://example.org' })).status,
    403,
  );
  const ws = new WebSocket(app.sync);
  await once(ws, 'open');
  ws.send('0'.repeat(48));
  assert.equal((await once(ws, 'close'))[0], 1008);
});
test('commits broadcast in the same room and survive restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pinraft-')),
    file = join(dir, 'rooms.db');
  let app = await listen(file);
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true });
  });
  const { room } = await (await create(app, seed().export({ mode: 'snapshot' }))).json();
  const a = await connect(app, room),
    b = await connect(app, room);
  const vv = a.doc.version();
  a.doc.getMap('meta').set('title', 'Board');
  const ack = once(a.client, 'message'),
    remote = once(b.client, 'message');
  a.client.send(a.doc.export({ mode: 'update', from: vv }));
  assert.equal((await ack)[0].toString(), 'saved');
  b.doc.import((await remote)[0]);
  assert.equal(b.doc.getMap('meta').get('title'), 'Board');
  await app.close();
  app = await listen(file);
  assert.equal((await connect(app, room)).doc.getMap('meta').get('title'), 'Board');
});
test('presence is opt-in, room scoped and ephemeral', async (t) => {
  const app = await listen();
  t.after(app.close);
  const createRoom = async () => (await (await create(app, seed().export({ mode: 'snapshot' }))).json()).room;
  const room = await createRoom();
  const { client: a } = await connect(app, room),
    { client: b } = await connect(app, room),
    { client: old } = await connect(app, room),
    { client: other } = await connect(app, await createRoom());
  const unexpected = [];
  for (const ws of [old, other]) ws.on('message', (m) => unexpected.push(m.toString()));
  const subscribe = async (ws) => {
    ws.send('cursors');
    const pong = once(ws, 'pong');
    ws.ping();
    await pong;
  };
  await subscribe(other);
  await subscribe(b);
  await subscribe(a);
  const cursor = { page: 'first', x: 32, y: 82 };
  const next = once(b, 'message', { signal: AbortSignal.timeout(3000) });
  a.send(JSON.stringify(cursor));
  const event = JSON.parse((await next)[0]);
  assert.deepEqual(event.cursor, cursor);
  const leave = once(b, 'message', { signal: AbortSignal.timeout(3000) });
  a.close();
  assert.deepEqual(JSON.parse((await leave)[0]), { id: event.id, cursor: null });
  const copy = await connect(app, room);
  assert.deepEqual(copy.doc.toJSON(), seed().toJSON());
  assert.deepEqual(unexpected, []);
});
