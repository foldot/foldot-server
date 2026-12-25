import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { LoroDoc, LoroMap } from 'loro-crdt';
import { storage } from '../dist/store.js';
import { project, toGraph } from '../dist/shared/contract.js';
test('a shape becomes a note during a peer edit, retaining wire, comment and prototype relations on reload', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = new LoroDoc(),
    peer = new LoroDoc(),
    reopened = new LoroDoc();
  try {
    const rows = doc.getMap('shapes');
    const meta = doc.getMap('meta');
    meta.set('title', 'Opening');
    meta.set('version', 1);
    const add = (id, kind, z, props = {}) => {
      const row = rows.setContainer(id, new LoroMap());
      for (const [k, v] of Object.entries({
        kind,
        z,
        geometry: { x: 120 * z, y: 0, width: 100, height: 100, angle: 0 },
        fill: '#ffea99',
        ink: '#162a37',
        text: id,
        size: 18,
        ...props,
      }))
        row.set(k, v);
      return row;
    };
    const card = add('check', 'star', 1, { sides: 6, innerRadius: 0.25, fitText: false });
    add('open', 'note', 2);
    add('link', 'wire', 3, { from: 'check', to: 'open', text: 'Yes', routing: 'curve' });
    add('pin', 'comment', 4, { anchor: 'check', pin: { u: 0.7, v: 0.2 } });
    add('first', 'frame', 5, { sourceNote: 'check' });
    const snap = (doc) => doc.export({ mode: 'snapshot' });
    store.write('test', snap(doc), doc, true);
    const relations = () => toGraph(store.read('test').data).relations;
    const expected = relations();
    assert.deepEqual(
      expected
        .filter((r) => r.target === 'shape:check')
        .map((r) => r.kind)
        .sort(),
      ['anchor', 'from', 'sourceNote'],
    );
    peer.import(snap(doc));
    const other = peer.getMap('shapes').get('check');
    // The new settings must win their individual registers, independently
    // of the concurrent kind change. Advance the peer with a text edit.
    for (const ch of ['L', 'Le', 'Lev', 'Leve', 'Level']) other.set('text', ch);
    other.set('sides', 9);
    other.set('innerRadius', 0.4);
    other.set('fitText', true);
    other.set('text', 'Level?');
    const previous = doc.frontiers();
    card.set('kind', 'note');
    card.delete('sides');
    card.delete('innerRadius');
    card.delete('fitText');
    doc.import(snap(peer));
    assert.equal(card.get('sides'), 9);
    assert.equal(card.get('innerRadius'), 0.4);
    assert.equal(card.get('fitText'), true);
    store.write('test', snap(doc), doc, false, previous);
    const saved = store.read('test');
    const note = saved.data.shapes.find((s) => s.id === 'check');
    assert.equal(note.kind, 'note');
    assert.equal(note.text, 'Level?');
    for (const k of ['fitText', 'sides', 'innerRadius']) assert.ok(!(k in note));
    assert.deepEqual(relations(), expected);
    reopened.import(storage(db).load('test'));
    assert.deepEqual(toGraph(project(reopened)), toGraph(saved.data));
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    card.set('innerRadius', 3);
    assert.throws(() => store.write('test', snap(doc), doc));
    assert.equal(store.read('test').revision, saved.revision);
  } finally {
    doc.free();
    peer.free();
    reopened.free();
    db.close();
  }
});
