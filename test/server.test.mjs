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
test('viewer links receive projected state, update live and can be revoked', async (t) => {
  const app = await listen();
  t.after(app.close);
  const d = seed();
  d.getMap('meta').set('title', 'Former title');
  d.commit();
  d.getMap('meta').set('title', 'Review');
  const { room } = await (await create(app, d.export({ mode: 'snapshot' }))).json();
  const manage = async (action) =>
    fetch(app.url + '/views', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, action }),
    });
  const { view } = await (await manage('enable')).json();
  assert.notEqual(view, room);
  assert.equal((await (await manage('enable')).json()).view, view);
  const watcher = new WebSocket(app.sync);
  await once(watcher, 'open');
  const message = () =>
    once(watcher, 'message', { signal: AbortSignal.timeout(3000) }).then(([m]) => m.toString());
  const first = message();
  watcher.send('view:' + view);
  const text = await first;
  assert.equal(JSON.parse(text).entities[0].properties.title, 'Review');
  assert.ok(!text.includes('Former title') && !text.includes(room));
  const { client, doc } = await connect(app, room);
  const from = doc.version();
  doc.getMap('meta').set('title', 'Updated');
  const fresh = message();
  client.send(doc.export({ mode: 'update', from }));
  assert.equal(JSON.parse(await fresh).entities[0].properties.title, 'Updated');
  const closed = once(watcher, 'close');
  assert.equal((await manage('revoke')).status, 204);
  assert.equal((await closed)[0], 1008);
  assert.notEqual((await (await manage('enable')).json()).view, view);
});
test('a review link survives service restart, stays read-only and never changes the room', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pinraft-review-')),
    file = join(dir, 'room.db');
  let app = await listen(file);
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true });
  });
  const { room } = await (await create(app, seed().export({ mode: 'snapshot' }))).json();
  const { view } = await (
    await fetch(app.url + '/views', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, action: 'enable' }),
    })
  ).json();
  await app.close();
  app = await listen(file);
  const viewer = new WebSocket(app.sync);
  await once(viewer, 'open');
  const first = once(viewer, 'message', { signal: AbortSignal.timeout(3000) });
  viewer.send('view:' + view);
  assert.equal(JSON.parse((await first)[0]).contract, 'pinraft.board/1');
  const closed = once(viewer, 'close', { signal: AbortSignal.timeout(3000) });
  const other = seed();
  other.getMap('meta').set('title', 'Not accepted');
  viewer.send(other.export({ mode: 'snapshot' }));
  assert.equal((await closed)[0], 1008);
  const { doc } = await connect(app, room);
  assert.equal(doc.getMap('meta').get('title'), undefined);
});
test('viewport broadcasts replay to late editors in the same room and end on disconnect', async (t) => {
  const app = await listen();
  t.after(app.close);
  const { room } = await (await create(app, seed().export({ mode: 'snapshot' }))).json();
  const { client: host } = await connect(app, room);
  const cursor = {
    name: 'River',
    page: 'first',
    x: 0,
    y: 0,
    view: { x: 20, y: 50, width: 600, height: 350 },
    quiet: true,
  };
  host.send('cursors');
  host.send(JSON.stringify(cursor));
  const pong = once(host, 'pong');
  host.ping();
  await pong;
  const { client: guest } = await connect(app, room);
  const update = once(guest, 'message', { signal: AbortSignal.timeout(3000) });
  guest.send('cursors');
  const event = JSON.parse((await update)[0]);
  assert.deepEqual(event.cursor, cursor);
  const stopped = once(guest, 'message', { signal: AbortSignal.timeout(3000) });
  host.close();
  assert.deepEqual(JSON.parse((await stopped)[0]), { id: event.id, cursor: null });
});
test('shared versions preserve committed state, are room-specific and survive restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pinraft-versions-')),
    file = join(dir, 'db');
  let app = await listen(file);
  t.after(async () => {
    await app.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const d = seed();
  d.getMap('meta').set('title', 'Sprint one');
  const make = async () => (await (await create(app, d.export({ mode: 'snapshot' }))).json()).room;
  const room = await make(),
    second = await make();
  const call = (key, action, fields = {}) =>
    fetch(app.url + '/versions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: key, action, ...fields }),
    });
  const save = await call(room, 'save', { name: '第一版' });
  assert.equal(save.status, 201);
  const item = await save.json();
  assert.equal(item.revision, 1);
  assert.equal(item.name, '第一版');
  assert.equal((await call(second, 'read', { id: item.id })).status, 404);
  assert.equal((await call(room, 'save', { name: ' ' })).status, 400);
  const { client, doc } = await connect(app, room),
    from = doc.version();
  doc.getMap('meta').set('title', 'Two');
  const ack = once(client, 'message');
  client.send(doc.export({ mode: 'update', from }));
  await ack;
  await app.close();
  app = await listen(file);
  assert.deepEqual(await (await call(room, 'list')).json(), [item]);
  const graph = await (await call(room, 'read', { id: item.id })).json();
  assert.equal(graph.entities[0].properties.title, 'Sprint one');
  assert.equal((await connect(app, room)).doc.getMap('meta').get('title'), 'Two');
});
test('shared timers are room scoped, transient and replay remaining time', async (t) => {
  const app = await listen();
  t.after(app.close);
  const make = async () => (await (await create(app, seed().export({ mode: 'snapshot' }))).json()).room;
  const room = await make(),
    other = await make();
  const join = async (key) => (await connect(app, key)).client;
  const a = await join(room),
    b = await join(room),
    c = await join(other);
  const read = (ws) =>
    once(ws, 'message', { signal: AbortSignal.timeout(3500) }).then(
      ([data]) => JSON.parse(data.toString()).timer,
    );
  const send = (ws, cmd) => {
    const next = read(ws);
    ws.send(cmd === 'timers' ? cmd : JSON.stringify({ timer: cmd }));
    return next;
  };
  assert.equal(await send(a, 'timers'), null);
  assert.equal((await send(a, 60)).running, true);
  const later = await send(b, 'timers');
  assert.ok(later.remaining > 0 && later.remaining <= 60000);
  assert.equal(await send(c, 'timers'), null);
  const paused = read(a);
  assert.equal((await send(b, 'pause')).running, false);
  const left = (await paused).remaining;
  const extended = read(a);
  await send(b, 'extend');
  assert.equal((await extended).remaining, left + 60000);
  const stopped = read(a);
  await send(b, 'stop');
  assert.equal(await stopped, null);
  const { doc } = await connect(app, room);
  assert.deepEqual(doc.toJSON(), seed().toJSON());
});
test('voting is ephemeral, isolated and excludes hidden notes and live totals', async (t) => {
  const app = await listen();
  t.after(app.close);
  const d = seed();
  for (const id of ['a', 'b', 'hidden']) {
    const row = d.getMap('shapes').ensureMergeableMap(id);
    for (const [key, value] of Object.entries({
      kind: 'note',
      text: id,
      z: 1,
      ink: '#181818',
      fill: '#ffffff',
      size: 20,
      hidden: id === 'hidden',
      geometry: { x: 1, y: 2, width: 40, height: 40, angle: 0 },
    }))
      row.set(key, value);
  }
  const room = async () => (await (await create(app, d.export({ mode: 'snapshot' }))).json()).room;
  const key = await room(),
    other = await room();
  const a = (await connect(app, key)).client,
    b = (await connect(app, other)).client;
  const read = (ws) =>
    once(ws, 'message', { signal: AbortSignal.timeout(3500) }).then(
      ([msg]) => JSON.parse(msg.toString()).ballot,
    );
  async function send(ws, action) {
    const next = read(ws);
    ws.send(typeof action === 'string' ? action : JSON.stringify({ ballot: action }));
    return next;
  }
  const join = 'votes:12345678-1234-1234-1234-123456789abc';
  assert.equal(await send(a, join), null);
  const round = await send(a, { action: 'start', page: 'first', limit: 1 });
  assert.equal(round.options.length, 2);
  assert.equal(await send(b, join), null);
  const choose = (item) => send(a, { action: 'choose', item, id: round.id });
  assert.deepEqual((await choose('a')).mine, ['a']);
  const state = await choose('b');
  assert.deepEqual(state.mine, ['a']);
  assert.ok(state.options.every((v) => v.count === undefined));
  const result = await send(a, { action: 'finish', id: round.id });
  assert.equal(result.options.find((v) => v.id === 'a').count, 1);
  assert.deepEqual((await connect(app, key)).doc.toJSON(), d.toJSON());
});
test('a rejected update is discarded before another editor commits to the same room', async (t) => {
  const app = await listen();
  t.after(app.close);
  const { room } = await (await create(app, seed().export({ mode: 'snapshot' }))).json();
  const a = await connect(app, room),
    b = await connect(app, room);
  const edit = async (peer, key, value, event) => {
    const from = peer.doc.version();
    peer.doc.getMap('meta').set(key, value);
    const waiting = once(peer.client, event, { signal: AbortSignal.timeout(4000) });
    peer.client.send(peer.doc.export({ mode: 'update', from }));
    return (await waiting)[0];
  };
  const remote = once(b.client, 'message', { signal: AbortSignal.timeout(4000) });
  assert.equal((await edit(a, 'title', 'Committed', 'message')).toString(), 'saved');
  b.doc.import((await remote)[0]);
  assert.equal(await edit(a, 'paper', 'invalid', 'close'), 1007);
  assert.equal((await edit(b, 'title', 'Final', 'message')).toString(), 'saved');
  const c = await connect(app, room);
  assert.equal(c.doc.getMap('meta').get('title'), 'Final');
  assert.equal(c.doc.getMap('meta').get('paper'), undefined);
});
test('cursor bursts deliver the final position and name, and clearing cancels pending updates', async (t) => {
  const app = await listen();
  t.after(app.close);
  const { room } = await (await create(app, seed().export({ mode: 'snapshot' }))).json();
  const { client: a } = await connect(app, room),
    { client: b } = await connect(app, room);
  for (const ws of [a, b]) {
    const pong = once(ws, 'pong');
    ws.send('cursors');
    ws.ping();
    await pong;
  }
  const seen = [];
  b.on('message', (data) => seen.push(JSON.parse(data).cursor));
  const send = (x, name) => a.send(JSON.stringify({ page: 'first', x, y: 6, name }));
  for (let i = 0; i < 12; i++) send(i, 'Kai');
  send(12, 'Sky');
  const ready = async (test) => {
    for (let n = 0; n < 100; n++) {
      if (test()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(JSON.stringify(seen));
  };
  await ready(() => seen.at(-1)?.x === 12);
  assert.deepEqual(seen.at(-1), { page: 'first', x: 12, y: 6, name: 'Sky' });
  send(13, 'Kai');
  send(14, 'Kai');
  a.send('null');
  await ready(() => seen.at(-1) === null);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(seen.at(-1), null);
  a.close();
  b.close();
});
