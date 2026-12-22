import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { LoroDoc, LoroMap } from 'loro-crdt';
import { storage } from '../dist/store.js';
import { project, toGraph, reviewDocument } from '../dist/shared/contract.js';

test('note sources, prototype groups and authored baselines persist separately and reject invalid links', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = new LoroDoc();
  const rows = doc.getMap('shapes'),
    meta = doc.getMap('meta');
  meta.set('version', 1);
  meta.set('title', 'Tickets');
  function add(id, kind, z, patch = {}) {
    const row = rows.setContainer(id, new LoroMap());
    for (const [k, v] of Object.entries({
      kind,
      z,
      geometry: { x: 120 * z, y: 0, width: 100, height: 100, angle: 0 },
      ink: '#222222',
      fill: '#ffffff',
      size: 18,
      text: id,
      ...patch,
    }))
      row.set(k, v);
    return row;
  }
  const source = add('note-a', 'note', 0);
  add('note-b', 'note', 1);
  const first = add('first', 'frame', 2, { sourceNote: 'note-a' });
  const second = add('second', 'frame', 3, { sourceNote: 'note-b', storyRoot: 'first' });
  const title = add('heading', 'text', 4, {
    parent: 'first',
    storySlot: { role: 'title', value: 'heading' },
  });
  const snap = () => doc.export({ mode: 'snapshot' });
  const before = snap();
  store.write('room', before, doc, true);
  const edges = () =>
    db
      .prepare(
        "SELECT source,kind,target FROM relations WHERE room='room' AND kind IN ('sourceNote','storyRoot') ORDER BY source,kind",
      )
      .all()
      .map((row) => [row.source, row.kind, row.target]);
  assert.deepEqual(edges(), [
    ['shape:first', 'sourceNote', 'shape:note-a'],
    ['shape:second', 'sourceNote', 'shape:note-b'],
    ['shape:second', 'storyRoot', 'shape:first'],
  ]);
  const original = toGraph(store.read('room').data);
  assert.deepEqual(original, toGraph(project(doc)));
  assert.deepEqual(original.entities.find((e) => e.id === 'shape:heading').properties.storySlot, {
    role: 'title',
    value: 'heading',
  });
  assert.doesNotMatch(
    JSON.stringify(toGraph(reviewDocument(store.read('room').data))),
    /storySlot|storyRoot|sourceNote/,
  );
  for (const [row, key, value] of [
    [source, 'sourceNote', 'note-b'],
    [second, 'storyRoot', 'note-a'],
    [first, 'sourceNote', 'missing'],
    [title, 'storySlot', { role: 'accent', value: '#ffffff' }],
    [title, 'storySlot', { role: 'title', value: 'x'.repeat(129) }],
    [second, 'storyRoot', 'second'],
  ]) {
    const old = row.get(key);
    row.set(key, value);
    assert.throws(() => store.write('room', snap(), doc));
    assert.deepEqual(store.load('room'), before);
    assert.equal(store.read('room').revision, 1);
    if (old === undefined) row.delete(key);
    else row.set(key, old);
  }
  const clean = new LoroDoc();
  clean.import(before);
  const previous = clean.frontiers();
  clean.getMap('shapes').get('second').set('geometry', { x: 800, y: 0, width: 240, height: 460, angle: 0 });
  store.write('room', clean.export({ mode: 'snapshot' }), clean, false, previous);
  assert.equal(store.read('room').data.shapes.find((s) => s.id === 'second').x, 800);
  assert.equal(edges().length, 3);
  clean.getMap('shapes').delete('note-b');
  store.write('room', clean.export({ mode: 'snapshot' }), clean);
  assert.equal(edges().length, 2);
  assert.equal(store.read('room').data.shapes.find((s) => s.id === 'second').sourceNote, undefined);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  clean.free();
  doc.free();
  db.close();
});
