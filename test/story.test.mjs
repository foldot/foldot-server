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

test('geometry-only moves refresh every linked SQL entity without erasing positional overrides', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = new LoroDoc();
  const rows = doc.getMap('shapes');
  doc.getMap('meta').set('version', 1);
  doc.getMap('meta').set('title', 'Dimensions');
  const box = { x: 24, y: 20, width: 180, height: 44, angle: 0 };
  function put(id, kind, z, patch = {}) {
    const row = rows.setContainer(id, new LoroMap());
    for (const [k, v] of Object.entries({
      kind,
      z,
      text: id,
      size: 18,
      fill: '#fffafa',
      ink: '#222222',
      geometry: box,
      ...patch,
    }))
      row.set(k, v);
    return row;
  }
  put('master', 'frame', 0, { geometry: { ...box, width: 300, height: 500 } });
  const heading = put('title', 'text', 1, { parent: 'master' });
  put('copy', 'frame', 2, {
    instanceOf: 'master',
    layoutLink: {},
    overrides: ['text'],
    geometry: { ...box, x: 900, y: 450 },
  });
  const linked = put('local', 'text', 3, {
    parent: 'copy',
    instanceOf: 'title',
    layoutLink: { x: 57 },
    overrides: ['text'],
  });
  const snap = () => doc.export({ mode: 'snapshot' });
  store.write('room', snap(), doc, true);
  const previous = doc.frontiers();
  heading.set('geometry', { ...box, x: 82, y: 38, width: 205, height: 76 });
  const body = snap();
  store.write('room', body, doc, false, previous);
  const read = store.read('room');
  assert.equal(read.revision, 2);
  const copy = read.data.shapes.find((s) => s.id === 'local');
  assert.deepEqual([copy.x, copy.y, copy.width, copy.height, copy.text], [57, 38, 205, 76, 'local']);
  assert.equal(read.data.shapes.find((s) => s.id === 'copy').x, 900);
  assert.equal(read.data.shapes.find((s) => s.id === 'copy').width, 300);
  assert.deepEqual(toGraph(read.data), toGraph(project(doc)));
  const restored = new LoroDoc();
  restored.import(store.load('room'));
  assert.deepEqual(toGraph(project(restored)), toGraph(read.data));
  assert.doesNotMatch(JSON.stringify(toGraph(reviewDocument(read.data))), /layoutLink|instanceOf|overrides/);
  for (const invalid of [
    { above: 1 },
    { width: -1 },
    { x: '25' },
    { extra: 1 },
    { height: 0 },
    { y: 1e11 },
    [],
  ]) {
    linked.set('layoutLink', invalid);
    assert.throws(() => store.write('room', snap(), doc));
    assert.deepEqual(store.load('room'), body);
    assert.equal(store.read('room').revision, 2);
  }
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  restored.free();
  doc.free();
  db.close();
});

test('pending design moves keep the last local geometry in SQL and omit review markers from the viewer', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = new LoroDoc();
  const rows = doc.getMap('shapes');
  doc.getMap('meta').set('version', 1);
  doc.getMap('meta').set('title', 'Layers');
  const geometry = { x: 20, y: 12, width: 100, height: 32, angle: 0 };
  function put(id, kind, z, patch = {}) {
    const row = rows.setContainer(id, new LoroMap());
    for (const [k, v] of Object.entries({
      kind,
      z,
      text: id,
      size: 18,
      fill: '#fffafa',
      ink: '#222222',
      geometry,
      ...patch,
    }))
      row.set(k, v);
    return row;
  }
  put('original', 'frame', 0);
  put('inner', 'frame', 1, { parent: 'original' });
  put('time', 'text', 2, { parent: 'inner', geometry: { ...geometry, x: 8, y: 4 } });
  put('copy', 'frame', 3, { instanceOf: 'original', overrides: ['text'] });
  const local = put('label', 'text', 4, {
    parent: 'copy',
    instanceOf: 'time',
    overrides: ['text'],
    layoutLink: {},
    designChange: 'moved',
  });
  const old = put('old', 'ellipse', 5, { parent: 'copy', designChange: 'removed' });
  const snap = () => doc.export({ mode: 'snapshot' });
  const before = snap();
  store.write('room', before, doc, true);
  const initial = store.read('room').data;
  assert.equal(initial.shapes.find((s) => s.id === 'label').x, 20);
  assert.equal(initial.shapes.find((s) => s.id === 'old').designChange, 'removed');
  assert.doesNotMatch(JSON.stringify(toGraph(reviewDocument(initial))), /designChange|layoutLink|instanceOf/);
  old.set('designChange', 'delete');
  assert.throws(() => store.write('room', snap(), doc));
  assert.deepEqual(store.load('room'), before);
  old.delete('designChange');
  put('copy-inner', 'frame', 6, { parent: 'copy', instanceOf: 'inner', overrides: ['text'] });
  local.set('parent', 'copy-inner');
  local.delete('designChange');
  store.write('room', snap(), doc);
  const after = store.read('room').data;
  assert.equal(after.shapes.find((s) => s.id === 'label').x, 8);
  assert.doesNotMatch(JSON.stringify(toGraph(after)), /designChange/);
  const restored = new LoroDoc();
  restored.import(store.load('room'));
  assert.deepEqual(toGraph(project(restored)), toGraph(after));
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  restored.free();
  doc.free();
  db.close();
});

test('mixed flow sources retain their SQL links through shape changes, review projection and deletion', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = new LoroDoc();
  const rows = doc.getMap('shapes'),
    meta = doc.getMap('meta');
  meta.set('version', 1);
  meta.set('title', 'Mixed flow');
  function add(id, kind, patch = {}) {
    const row = rows.setContainer(id, new LoroMap());
    for (const [key, value] of Object.entries({
      kind,
      z: 1,
      geometry: { x: 120, y: 20, width: 160, height: 120, angle: 0 },
      ink: '#112233',
      fill: '#ffffff',
      size: 18,
      text: id,
      ...patch,
    }))
      row.set(key, value);
    return row;
  }
  const source = add('decision', 'diamond', { text: 'Approve?' });
  add('draft', 'note');
  add('start', 'frame', { sourceNote: 'draft' });
  const screen = add('step', 'frame', { sourceNote: 'decision', storyRoot: 'start' });
  add('unsupported', 'text');
  const snap = () => doc.export({ mode: 'snapshot' });
  store.write('room', snap(), doc, true);
  const links = () =>
    db
      .prepare("SELECT source, target FROM relations WHERE room='room' AND kind='sourceNote' ORDER BY source")
      .all()
      .map((row) => [row.source, row.target]);
  assert.deepEqual(links(), [
    ['shape:start', 'shape:draft'],
    ['shape:step', 'shape:decision'],
  ]);
  for (const kind of ['rect', 'ellipse', 'diamond', 'triangle', 'star', 'polygon', 'callout', 'chevron']) {
    source.set('kind', kind);
    store.write('room', snap(), doc);
    assert.equal(links().length, 2);
    const loaded = store.read('room').data;
    assert.equal(loaded.shapes.find((s) => s.id === 'step').sourceNote, 'decision');
    assert.equal(loaded.shapes.find((s) => s.id === 'decision').kind, kind);
    assert.doesNotMatch(JSON.stringify(toGraph(reviewDocument(loaded))), /sourceNote|storyRoot/);
  }
  const prior = store.read('room').revision;
  screen.set('sourceNote', 'unsupported');
  assert.throws(() => store.write('room', snap(), doc));
  assert.equal(store.read('room').revision, prior);
  assert.equal(links().length, 2);
  screen.set('sourceNote', 'decision');
  rows.delete('decision');
  store.write('room', snap(), doc);
  assert.deepEqual(links(), [['shape:start', 'shape:draft']]);
  assert.equal(store.read('room').data.shapes.find((s) => s.id === 'step').sourceNote, undefined);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  doc.free();
  db.close();
});

test('long flow numbering persists the full decimal index, omits author baselines from review and rejects invalid indices', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = new LoroDoc();
  const rows = doc.getMap('shapes'),
    meta = doc.getMap('meta');
  meta.set('version', 1);
  meta.set('title', 'Long flow');
  for (let i = 1; i <= 105; i++) {
    const id = 'step' + i,
      value = String(i).padStart(2, '0');
    const row = rows.setContainer(id, new LoroMap());
    for (const [k, v] of Object.entries({
      kind: 'text',
      geometry: { x: 0, y: i * 92, width: 240, height: 80, angle: 0 },
      ink: '#112233',
      fill: '#ffffff',
      size: 24,
      z: i,
      text: value,
      storySlot: { role: 'index', value, ink: '#112233' },
    }))
      row.set(k, v);
  }
  const save = (create) => store.write('book', doc.export({ mode: 'snapshot' }), doc, create);
  save(true);
  const all = store.read('book').data;
  assert.equal(all.shapes.length, 105);
  for (let i = 1; i <= 105; i++) {
    const stored = all.shapes.find((s) => s.id === 'step' + i);
    assert.equal(stored.storySlot.value, String(i).padStart(2, '0'));
    assert.equal(stored.text, stored.storySlot.value);
  }
  assert.doesNotMatch(JSON.stringify(reviewDocument(all)), /storySlot/);
  const item = rows.get('step105');
  for (const value of ['1', '01a', '0100', '-13', '1.2', '100000', '50001', ' 99', '1e2']) {
    item.set('storySlot', { role: 'index', value, ink: '#112233' });
    assert.throws(() => save(false));
    assert.equal(store.read('book').revision, 1);
  }
  item.set('storySlot', { role: 'index', value: '1000', ink: '#112233' });
  save(false);
  const restored = new LoroDoc();
  restored.import(store.load('book'));
  assert.deepEqual(toGraph(project(restored)), toGraph(store.read('book').data));
  assert.equal(store.read('book').data.shapes.at(-1).storySlot.value, '1000');
  restored.free();
  doc.free();
  db.close();
});

test('choice sources survive SQLite normalization, a restart and movement, and leave no dangling edges', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = new LoroDoc();
  const rows = doc.getMap('shapes'),
    meta = doc.getMap('meta');
  meta.set('version', 1);
  meta.set('title', 'Print routes');
  const put = (id, kind, patch = {}) => {
    const r = rows.setContainer(id, new LoroMap());
    for (const [name, value] of Object.entries({
      kind,
      z: 1,
      geometry: { x: 0, y: 0, width: 100, height: 80, angle: 0 },
      fill: '#ffffff',
      ink: '#102339',
      text: id,
      size: 18,
      ...patch,
    }))
      r.set(name, value);
    return r;
  };
  put('decision', 'diamond');
  put('done', 'note');
  put('a', 'wire', { from: 'decision', to: 'done', text: 'Express' });
  put('b', 'wire', { from: 'decision', to: 'done', text: 'Standard' });
  put('start', 'frame', { sourceNote: 'decision' });
  put('end', 'frame', { sourceNote: 'done', storyRoot: 'start' });
  const button = put('first', 'button', {
    parent: 'start',
    to: 'end',
    storySlot: { role: 'action', value: 'Express' },
    sourceWire: 'a',
  });
  put('second', 'button', {
    parent: 'start',
    to: 'end',
    storySlot: { role: 'action', value: 'Standard' },
    sourceWire: 'b',
  });
  const snap = () => doc.export({ mode: 'snapshot' });
  store.write('live', snap(), doc, true);
  const stored = () =>
    db
      .prepare("SELECT source,target FROM relations WHERE room='live' AND kind='sourceWire' ORDER BY source")
      .all()
      .map((e) => [e.source, e.target]);
  assert.deepEqual(stored(), [
    ['shape:first', 'shape:a'],
    ['shape:second', 'shape:b'],
  ]);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS n FROM entities WHERE json_extract(properties,'$.sourceWire') IS NOT NULL")
      .get().n,
    0,
  );
  const previous = doc.frontiers();
  button.set('geometry', { x: 12, y: 24, width: 100, height: 60, angle: 0 });
  store.write('live', snap(), doc, false, previous);
  const reopened = storage(db),
    copy = new LoroDoc();
  copy.import(reopened.load('live'));
  assert.deepEqual(toGraph(reopened.read('live').data), toGraph(project(copy)));
  assert.equal(reopened.read('live').data.shapes.find((s) => s.id === 'first').x, 12);
  assert.doesNotMatch(
    JSON.stringify(toGraph(reviewDocument(reopened.read('live').data))),
    /sourceWire|storySlot|sourceNote/,
  );
  const before = reopened.read('live').revision;
  for (const bad of ['missing', 'done', 'first']) {
    button.set('sourceWire', bad);
    assert.throws(() => reopened.write('live', snap(), doc));
    assert.equal(reopened.read('live').revision, before);
    assert.equal(stored().length, 2);
  }
  button.set('sourceWire', 'a');
  rows.delete('a');
  reopened.write('live', snap(), doc);
  assert.deepEqual(stored(), [['shape:second', 'shape:b']]);
  rows.delete('decision');
  reopened.write('live', snap(), doc);
  assert.deepEqual(stored(), []);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  copy.free();
  doc.free();
  db.close();
});
