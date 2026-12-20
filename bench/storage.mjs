import { DatabaseSync } from 'node:sqlite';
import { LoroDoc, LoroMap } from 'loro-crdt';
import { storage } from '../dist/store.js';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
const count = Number(process.argv[2] ?? 2000);
const db = new DatabaseSync(':memory:'),
  repo = storage(db);
const doc = new LoroDoc();
doc.getMap('meta').set('version', 1);
const rows = doc.getMap('shapes');
for (let i = 0; i < count; i++) {
  const row = rows.setContainer('node' + i, new LoroMap());
  row.set('kind', 'note');
  row.set('z', i);
  row.set('geometry', { x: i * 10, y: 0, width: 160, height: 160, angle: 0 });
  row.set('size', 18);
  row.set('ink', '#112233');
  row.set('fill', '#f8e5aa');
  row.ensureMergeableText('text').update('Card ' + i);
  if (i > 0) row.set('to', 'node' + (i - 1));
}
const snapshot = () => doc.export({ mode: 'snapshot' });
repo.write('test', snapshot(), doc, true);
const samples = [];
for (let i = 0; i < 15; i++) {
  const previous = doc.frontiers();
  rows.get('node0').set('geometry', { x: 20 + i, y: 0, width: 160, height: 160, angle: 0 });
  const body = snapshot(),
    start = performance.now();
  repo.write('test', body, doc, false, process.argv.includes('--full') ? undefined : previous);
  samples.push(performance.now() - start);
}
const restored = repo.read('test');
assert.equal(restored.data.shapes[0].x, 34);
assert.equal(restored.revision, 16);
assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
console.log({
  count,
  medianWriteMs: +samples.sort((a, b) => a - b)[7].toFixed(2),
  bytes: repo.load('test').length,
});
doc.free();
db.close();
