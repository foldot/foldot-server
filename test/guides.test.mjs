import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { LoroDoc } from 'loro-crdt';
import { storage } from '../dist/store.js';
import { project, toGraph, reviewDocument } from '../dist/shared/contract.js';
function example() {
  const doc = new LoroDoc();
  doc.getMap('meta').set('version', 1);
  doc.getMap('meta').set('title', 'Print');
  doc.getMap('pages').set('first', { name: 'Posters', position: 0 });
  doc.getMap('guides').set('first:margin', { axis: 'x', position: 40.5, locked: true });
  return doc;
}
const snapshot = (doc) => doc.export({ mode: 'snapshot' });
test('page guides survive SQLite round trip, concurrent insert, rename and restart, and stay out of review', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    a = example(),
    b = new LoroDoc(),
    reopened = new LoroDoc();
  try {
    store.write('art', snapshot(a), a, true);
    b.import(snapshot(a));
    const prev = a.frontiers();
    a.getMap('guides').set('first:baseline', { axis: 'y', position: -20 });
    b.getMap('pages').set('first', { name: 'Program', position: 0 });
    b.getMap('guides').set('first:other', { axis: 'x', position: 240 });
    a.import(snapshot(b));
    store.write('art', snapshot(a), a, false, prev);
    const row = db.prepare("SELECT properties FROM entities WHERE room='art' AND type='page'").get();
    const page = JSON.parse(row.properties);
    assert.equal(page.name, 'Program');
    assert.deepEqual(
      page.guides.map((g) => g.position),
      [-20, 40.5, 240],
    );
    assert.equal(page.guides[1].locked, true);
    const next = storage(db);
    reopened.import(next.load('art'));
    const stored = next.read('art').data;
    assert.deepEqual(toGraph(stored), toGraph(project(reopened)));
    assert.doesNotMatch(JSON.stringify(toGraph(reviewDocument(stored))), /guides|baseline|margin/);
    for (const id of ['margin', 'baseline', 'other']) a.getMap('guides').delete('first:' + id);
    store.write('art', snapshot(a), a);
    assert.equal(next.read('art').data.pages[0].guides, undefined);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    a.free();
    b.free();
    reopened.free();
    db.close();
  }
});
test('invalid page guide data is rejected before the durable snapshot or revision changes', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = example();
  try {
    const original = snapshot(doc);
    store.write('print', original, doc, true);
    for (const [key, fields] of [
      ['first:g', { axis: 'z', position: 1 }],
      ['first:g', { axis: 'x', position: 1e8 }],
      ['first:g', { axis: 'x', position: 1, locked: 1 }],
      ['missing:g', { axis: 'y', position: 0 }],
      ['first:g', { axis: 'x', position: 1, id: 'other' }],
      ['bad', { axis: 'y', position: 0 }],
    ]) {
      const copy = new LoroDoc();
      copy.import(original);
      copy.getMap('guides').set(key, fields);
      assert.throws(() => store.write('print', snapshot(copy), copy));
      copy.free();
      assert.equal(store.read('print').revision, 1);
      assert.deepEqual(store.load('print'), original);
    }
  } finally {
    doc.free();
    db.close();
  }
});
