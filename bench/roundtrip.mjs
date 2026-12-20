import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createService } from '../dist/server.js';
import { LoroDoc, LoroMap } from 'loro-crdt';
import { WebSocket } from 'ws';
import { once } from 'node:events';
import assert from 'node:assert/strict';
const count = Number(process.argv[2] ?? 2000);
const dir = process.argv.includes('--disk') ? mkdtempSync(join(tmpdir(), 'pinraft-bench-')) : undefined;
const service = createService(dir ? join(dir, 'bench.db') : ':memory:');
service.server.listen(0, '127.0.0.1');
await once(service.server, 'listening');
const host = '127.0.0.1:' + service.server.address().port;
const doc = new LoroDoc();
try {
  doc.getMap('meta').set('version', 1);
  const rows = doc.getMap('shapes');
  for (let i = 0; i < count; i++) {
    const s = rows.setContainer('n' + i, new LoroMap());
    for (const [k, v] of Object.entries({
      kind: 'note',
      size: 18,
      fill: '#fff100',
      ink: '#235577',
      z: i,
      geometry: { x: i, y: 0, width: 170, height: 170, angle: 0 },
    }))
      s.set(k, v);
    s.ensureMergeableText('text').update('Card ' + i);
    if (i) s.set('to', 'n' + (i - 1));
  }
  const response = await fetch('http://' + host + '/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: doc.export({ mode: 'snapshot' }),
  });
  assert.equal(response.status, 201);
  const { room } = await response.json();
  const ws = new WebSocket('ws://' + host + '/sync');
  await once(ws, 'open');
  const wait = () => once(ws, 'message', { signal: AbortSignal.timeout(15000) });
  const first = wait();
  ws.send(room);
  await first;
  const samples = [];
  for (let i = 0; i < 15; i++) {
    const from = doc.version();
    rows.get('n0').set('geometry', { x: i + 20, y: 0, width: 170, height: 170, angle: 0 });
    const delta = doc.export({ mode: 'update', from });
    const ack = wait();
    const begin = performance.now();
    ws.send(delta);
    assert.equal((await ack)[0].toString(), 'saved');
    samples.push(performance.now() - begin);
  }
  console.log({ count, medianAckMs: +samples.sort((a, b) => a - b)[7].toFixed(2) });
  ws.close();
} finally {
  doc.free();
  const closed = once(service.server, 'close');
  service.close();
  await closed;
  if (dir) rmSync(dir, { recursive: true, force: true });
}
