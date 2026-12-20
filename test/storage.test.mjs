import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { LoroDoc, LoroMap } from 'loro-crdt';
import { storage } from '../dist/store.js';
import { project, toGraph } from '../dist/shared/contract.js';
function fixture() {
  const doc = new LoroDoc();
  doc.getMap('meta').set('version', 1);
  doc.getMap('meta').set('title', 'Trip');
  for (const id of ['frame', 'button']) {
    const s = doc.getMap('shapes').setContainer(id, new LoroMap());
    for (const [k, v] of Object.entries({
      kind: id,
      z: id === 'frame' ? 0 : 1,
      geometry: { x: 0, y: 0, width: 100, height: 100, angle: 0 },
      ink: '#112233',
      fill: '#ffffff',
      size: 18,
      text: id,
    }))
      s.set(k, v);
    if (id === 'button') {
      s.set('parent', 'frame');
      s.set('to', 'frame');
    }
  }
  return doc;
}
const snapshot = (doc) => doc.export({ mode: 'snapshot' });
test('old rooms acquire typed rows without replacing their history', () => {
  const db = new DatabaseSync(':memory:'),
    d = fixture(),
    raw = snapshot(d);
  db.exec('CREATE TABLE rooms(id TEXT PRIMARY KEY,body BLOB NOT NULL)');
  db.prepare('INSERT INTO rooms VALUES(?,?)').run('old', raw);
  const repo = storage(db);
  assert.deepEqual(repo.load('old'), raw);
  assert.deepEqual(toGraph(repo.read('old').data), toGraph(project(d)));
  assert.equal(
    db.prepare("select count(*) as n from relations where kind='to' and target='shape:frame'").get().n,
    1,
  );
  repo.load('old');
  assert.equal(repo.read('old').revision, 1);
  db.close();
});
test('forced write failure rolls back the snapshot, rows and revision', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture(),
    raw = snapshot(d);
  repo.write('a', raw, d, true);
  db.exec("create trigger fail before update on entities begin select raise(abort,'fail');end");
  d.getMap('meta').set('title', 'edit');
  assert.throws(() => repo.write('a', snapshot(d), d));
  assert.equal(repo.read('a').data.title, 'Trip');
  assert.deepEqual(repo.load('a'), raw);
  assert.equal(repo.read('a').revision, 1);
  db.close();
});
test('invalid edges fail closed and room keys isolate equal object IDs', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  for (const key of ['a', 'b']) repo.write(key, snapshot(d), d, true);
  d.getMap('shapes').get('button').set('to', 'missing');
  assert.throws(() => repo.write('a', snapshot(d), d));
  d.getMap('shapes').delete('button');
  repo.write('a', snapshot(d), d);
  assert.equal(repo.read('a').data.shapes.length, 1);
  assert.equal(repo.read('b').data.shapes.length, 2);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  db.close();
});
