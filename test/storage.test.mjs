import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { LoroDoc, LoroMap } from 'loro-crdt';
import { storage } from '../dist/store.js';
import { project, toGraph, reviewDocument } from '../dist/shared/contract.js';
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
test('cell maps and atomic tables project identically through SQL and checkpoints', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db);
  for (const nested of [false, true]) {
    const d = fixture(),
      table = d.getMap('shapes').get('button');
    table.set('kind', 'table');
    const values = { columns: [{ id: 'a', title: '' }], rowCount: 1, cells: { '0:a': '中文\nrow' } };
    if (nested) {
      const fields = table.ensureMergeableMap('table');
      fields.set('columns', values.columns);
      fields.set('rowCount', 1);
      fields.ensureMergeableMap('cells').set('0:a', values.cells['0:a']);
    } else table.set('table', values);
    const id = 'grid' + Number(nested);
    repo.write(id, snapshot(d), d, true);
    const restored = new LoroDoc();
    restored.import(repo.load(id));
    assert.deepEqual(toGraph(project(restored)), toGraph(repo.read(id).data));
    assert.deepEqual(repo.read(id).data.shapes.find((s) => s.kind === 'table').table, values);
  }
  db.close();
});
test('discussion relations are queryable and invalid parents fail atomically', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const rows = d.getMap('shapes');
  for (const id of ['question', 'reply']) {
    const row = rows.setContainer(id, new LoroMap());
    for (const [k, v] of Object.entries({ ...rows.get('frame').toJSON(), kind: 'comment', text: id }))
      row.set(k, v);
  }
  rows.get('reply').set('replyTo', 'question');
  repo.write('thread', snapshot(d), d, true);
  assert.equal(
    db.prepare("select target from relations where source='shape:reply' and kind='replyTo'").get().target,
    'shape:question',
  );
  rows.get('reply').set('replyTo', 'frame');
  assert.throws(() => repo.write('thread', snapshot(d), d));
  assert.equal(repo.read('thread').revision, 1);
  assert.equal(repo.read('thread').data.shapes.find((s) => s.id === 'reply').replyTo, 'question');
  db.close();
});
test('Loro inline formatting projects to graph ranges and survives SQL round trips', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  d.configTextStyle({ italic: { expand: 'after' } });
  const s = d.getMap('shapes').get('button');
  s.delete('text');
  const text = s.ensureMergeableText('text');
  text.update('A🌱中文');
  text.mark({ start: 1, end: 4 }, 'italic', true);
  s.set('rich', true);
  repo.write('marks', snapshot(d), d, true);
  const saved = repo.read('marks').data.shapes.find((s) => s.id === 'button');
  assert.deepEqual(saved.marks, [{ start: 1, end: 4, format: 'italic' }]);
  assert.equal(saved.text, 'A🌱中文');
  db.close();
});
test('branching wires are independent graph entities in the same room', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const rows = d.getMap('shapes');
  for (const id of ['a', 'b']) {
    const target = rows.setContainer('target' + id, new LoroMap());
    for (const [k, v] of Object.entries({ ...rows.get('frame').toJSON(), kind: 'note' })) target.set(k, v);
    const edge = rows.setContainer('wire' + id, new LoroMap());
    for (const [k, v] of Object.entries({
      ...rows.get('frame').toJSON(),
      kind: 'wire',
      from: 'frame',
      to: 'target' + id,
      routing: 'elbow',
    }))
      edge.set(k, v);
  }
  repo.write('diagram', snapshot(d), d, true);
  assert.equal(
    db.prepare("select count(*) as n from relations where kind='from' and target='shape:frame'").get().n,
    2,
  );
  assert.equal(repo.read('diagram').data.shapes.filter((s) => s.kind === 'wire').length, 2);
  db.close();
});
import { viewPayload } from '../dist/views.js';
test('review projections exclude hidden frames, descendants and discussions', () => {
  const source = project(fixture());
  const frame = source.shapes.find((s) => s.id === 'frame');
  frame.hidden = true;
  source.shapes.push({ ...frame, kind: 'comment', id: 'question', hidden: false, text: 'Draft comment' });
  const view = JSON.parse(viewPayload(source));
  assert.equal(view.entities.filter((e) => e.id.startsWith('shape:')).length, 0);
  assert.deepEqual(view.relations, []);
});
test('frame layout properties persist and invalid distribution is rejected', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const frame = d.getMap('shapes').get('frame');
  frame.set('layout', 'vertical');
  frame.set('distribute', 'between');
  frame.set('crossAlign', 'stretch');
  repo.write('layout', snapshot(d), d, true);
  assert.equal(repo.read('layout').data.shapes.find((s) => s.id === 'frame').crossAlign, 'stretch');
  frame.set('distribute', 'bad');
  assert.throws(() => repo.write('layout', snapshot(d), d));
  db.close();
});
test('parametric shapes survive SQL and reject invalid vertex counts', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const s = d.getMap('shapes').get('button');
  s.set('kind', 'star');
  s.set('sides', 7);
  s.set('innerRadius', 0.35);
  s.set('dash', 'dotted');
  repo.write('star', snapshot(d), d, true);
  assert.equal(repo.read('star').data.shapes.find((v) => v.kind === 'star').sides, 7);
  s.set('sides', 128);
  assert.throws(() => repo.write('star', snapshot(d), d));
  db.close();
});
test('layer names are independent from visible text in storage', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  d.getMap('shapes').get('button').set('name', 'Primary action');
  repo.write('named', snapshot(d), d, true);
  const item = repo.read('named').data.shapes.find((s) => s.id === 'button');
  assert.equal(item.name, 'Primary action');
  assert.equal(item.text, 'button');
  db.close();
});
test('both simple and cubic path vertices persist with validated dimensions', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const row = d.getMap('shapes').get('button');
  row.set('kind', 'path');
  row.set('points', [
    [0, 0],
    [45, 20, -20, 0, 20, 0],
    [100, 80],
  ]);
  row.set('closed', true);
  repo.write('path', snapshot(d), d, true);
  assert.equal(repo.read('path').data.shapes.find((s) => s.id === 'button').points[1].length, 6);
  row.set('points', [
    [0, 0],
    [10, 10],
  ]);
  assert.throws(() => repo.write('path', snapshot(d), d));
  db.close();
});
test('concurrent deletion and late wire creation preserve history without a broken SQL edge', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    a = fixture();
  const b = new LoroDoc();
  b.import(snapshot(a));
  a.getMap('shapes').delete('button');
  const edge = b.getMap('shapes').setContainer('newWire', new LoroMap());
  for (const [key, value] of Object.entries({
    ...b.getMap('shapes').get('frame').toJSON(),
    kind: 'wire',
    from: 'frame',
    to: 'button',
  }))
    edge.set(key, value);
  a.import(snapshot(b));
  repo.write('race', snapshot(a), a, true);
  assert.equal(repo.read('race').data.shapes.length, 1);
  const restored = new LoroDoc();
  restored.import(repo.load('race'));
  assert.ok(restored.getMap('shapes').get('newWire'));
  assert.deepEqual(toGraph(project(restored)), toGraph(repo.read('race').data));
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  db.close();
});
test('filled vectors can omit an outline in durable storage', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const s = d.getMap('shapes').get('button');
  s.set('kind', 'path');
  s.set('noStroke', true);
  s.set('interior', '#332233');
  s.set('points', [
    [0, 0],
    [10, 0],
    [10, 10],
  ]);
  s.set('closed', true);
  repo.write('shape', snapshot(d), d, true);
  assert.equal(repo.read('shape').data.shapes.find((s) => s.id === 'button').noStroke, true);
  db.close();
});
test('widget fields survive SQL projection but are excluded from review data', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const s = d.getMap('shapes').get('button');
  s.set('kind', 'embed');
  s.set('component', 'widget');
  const props = s.ensureMergeableMap('props');
  props.set('count', '42');
  props.set('description', '"Local details"');
  repo.write('widget', snapshot(d), d, true);
  const data = repo.read('widget').data;
  assert.equal(data.shapes.find((v) => v.id === 'button').props.count, '42');
  assert.equal(viewPayload(data).includes('Local details'), false);
  db.close();
});
test('gradient metadata round trips and disallows unknown paint sources', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const frame = d.getMap('shapes').get('frame');
  const gradient = { type: 'linear', color: '#aa7799', angle: 30 };
  frame.set('gradient', gradient);
  repo.write('paint', snapshot(d), d, true);
  assert.deepEqual(repo.read('paint').data.shapes.find((s) => s.id === 'frame').gradient, gradient);
  frame.set('gradient', { ...gradient, color: 'unknown' });
  assert.throws(() => repo.write('paint', snapshot(d), d));
  db.close();
});
test('component library entries remain addressable across pages', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  d.getMap('pages').set('first', { name: 'One', position: 0 });
  d.getMap('pages').set('second', { name: 'Two', position: 1 });
  const shapes = d.getMap('shapes');
  const item = shapes.setContainer('copy', new LoroMap());
  for (const [k, v] of Object.entries({
    ...shapes.get('frame').toJSON(),
    kind: 'button',
    instanceOf: 'button',
    page: 'second',
  }))
    item.set(k, v);
  shapes.get('button').set('library', true);
  repo.write('kit', snapshot(d), d, true);
  const data = repo.read('kit').data;
  assert.equal(data.shapes.find((s) => s.library).id, 'button');
  assert.equal(data.shapes.find((s) => s.id === 'copy').instanceOf, 'button');
  db.close();
});
test('a hidden parent suppresses all descendants in the review projection regardless of storage order', () => {
  const data = project(fixture());
  const f = data.shapes.find((s) => s.id === 'frame');
  const child = data.shapes.find((s) => s.id === 'button');
  const inner = { ...f, id: 'inner', parent: f.id };
  const nested = { ...f, id: 'nested', parent: inner.id };
  child.parent = 'nested';
  f.hidden = true;
  data.shapes = [child, nested, inner, f];
  assert.equal(JSON.parse(viewPayload(data)).entities.filter((e) => e.id.startsWith('shape:')).length, 0);
  f.parent = 'nested';
  assert.throws(() => toGraph(data), /cycle/);
});
test('aspect crop metadata survives storage while older normalized crops still load', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const image = d.getMap('shapes').get('button');
  image.set('kind', 'image');
  image.set('source', 'data:image/png;base64,AA==');
  for (const [id, crop] of [
    ['old', { x: 0.25, y: 0.25, zoom: 2 }],
    ['new', { aspect: 2, x: 0.5, y: 0, zoom: 1 }],
  ]) {
    image.set('crop', crop);
    repo.write(id, snapshot(d), d, true);
    assert.deepEqual(repo.read(id).data.shapes.find((s) => s.kind === 'image').crop, crop);
  }
  db.close();
});
test('normalized vector contours persist and malformed coordinates fail before SQL mutation', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const row = d.getMap('shapes').get('button');
  row.set('kind', 'compound');
  row.set('contours', [
    [
      [
        [0, 0],
        [0, 1],
        [1, 1],
        [0, 0],
      ],
    ],
  ]);
  repo.write('logo', snapshot(d), d, true);
  assert.equal(repo.read('logo').data.shapes.find((s) => s.id === 'button').contours.length, 1);
  row.set('contours', [
    [
      [
        [0, 0],
        [0, -1],
        [1, 1],
        [0, 0],
      ],
    ],
  ]);
  assert.throws(() => repo.write('logo', snapshot(d), d));
  db.close();
});
test('topic edges project to SQL while collapsed descendants stay out of reviews', () => {
  const d = fixture(),
    db = new DatabaseSync(':memory:'),
    repo = storage(db);
  for (const id of ['root', 'child']) {
    const row = d.getMap('shapes').setContainer(id, new LoroMap());
    for (const [key, value] of Object.entries({
      ...d.getMap('shapes').get('frame').toJSON(),
      kind: 'topic',
      text: id,
    }))
      row.set(key, value);
    if (id === 'child') row.set('branchOf', 'root');
    else row.set('collapsed', true);
  }
  repo.write('topics', snapshot(d), d, true);
  const doc = repo.read('topics').data;
  assert.equal(doc.shapes.find((s) => s.id === 'child').branchOf, 'root');
  assert.ok(!viewPayload(doc).includes('shape:child'));
  d.getMap('shapes').get('root').set('branchOf', 'child');
  assert.throws(() => repo.write('topics', snapshot(d), d));
  db.close();
});
test('geometry fast path updates exactly changed objects and rolls back invalid or failed commits', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const root = d.getMap('shapes');
  repo.write('move', snapshot(d), d, true);
  db.exec(
    'CREATE TABLE touched(id TEXT);CREATE TRIGGER touchedShape AFTER UPDATE ON entities BEGIN INSERT INTO touched VALUES(new.id); END;',
  );
  const before = d.frontiers();
  const item = root.get('button');
  item.set('geometry', { x: 15, y: 26, width: 160, height: 60, angle: 0.25 });
  const updated = snapshot(d);
  repo.write('move', updated, d, false, before);
  assert.deepEqual(
    db
      .prepare('select id from touched')
      .all()
      .map((r) => r.id),
    ['shape:button'],
  );
  assert.deepEqual(toGraph(repo.read('move').data), toGraph(project(d)));
  assert.equal(repo.read('move').revision, 2);
  const current = d.frontiers();
  item.set('geometry', { x: 12, y: 19, width: -1, height: 60, angle: 0 });
  assert.throws(() => repo.write('move', snapshot(d), d, false, current));
  assert.deepEqual(repo.load('move'), updated);
  item.set('geometry', { x: 12, y: 19, width: 160, height: 60, angle: 0 });
  db.exec("CREATE TRIGGER rollbackMove BEFORE UPDATE ON entities BEGIN SELECT RAISE(ABORT,'fail'); END;");
  assert.throws(() => repo.write('move', snapshot(d), d, false, current));
  assert.equal(repo.read('move').revision, 2);
  assert.deepEqual(repo.load('move'), updated);
  db.close();
});
test('incremental SQL projection agrees with full projection across mixed peer updates', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    source = fixture();
  repo.write('mixed', snapshot(source), source, true);
  for (let i = 0; i < 75; i++) {
    const server = new LoroDoc();
    server.import(repo.load('mixed'));
    const previous = server.frontiers(),
      from = source.version();
    const entry = source.getMap('shapes').get(i % 2 ? 'frame' : 'button');
    entry.set('geometry', { x: i, y: 200 - i, width: 140, height: 63, angle: 0 });
    if (i % 5 === 0) entry.set('text', 'Update ' + i);
    if (i % 7 === 0) source.getMap('shapes').get('button').set('to', 'frame');
    server.import(source.export({ mode: 'update', from }));
    repo.write('mixed', snapshot(server), server, false, previous);
    assert.deepEqual(toGraph(repo.read('mixed').data), toGraph(project(source)));
    assert.equal(repo.read('mixed').revision, i + 2);
    server.free();
  }
  db.close();
});
test('constraint metadata survives incremental frame and child geometry commits', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    d = fixture();
  const child = d.getMap('shapes').get('button'),
    frame = d.getMap('shapes').get('frame');
  child.set('horizontal', 'end');
  child.set('vertical', 'stretch');
  repo.write('anchored', snapshot(d), d, true);
  const previous = d.frontiers();
  frame.set('geometry', { x: 0, y: 0, width: 600, height: 500, angle: 0 });
  child.set('geometry', { x: 300, y: 200, width: 150, height: 70, angle: 0 });
  repo.write('anchored', snapshot(d), d, false, previous);
  const saved = repo.read('anchored').data.shapes.find((s) => s.id === 'button');
  assert.equal(saved.horizontal, 'end');
  assert.equal(saved.vertical, 'stretch');
  assert.equal(saved.x, 300);
  child.set('vertical', 'unknown');
  assert.throws(() => repo.write('anchored', snapshot(d), d));
  db.close();
});
test('color entities have one definition, linked projections and no private palette in reviews', () => {
  const d = fixture(),
    db = new DatabaseSync(':memory:'),
    repo = storage(db);
  d.getMap('styles').set('ocean', { name: 'Private palette', fill: '#117799' });
  d.getMap('shapes').get('button').set('style', 'ocean');
  repo.write('colors', snapshot(d), d, true);
  const doc = repo.read('colors').data;
  assert.equal(doc.styles[0].name, 'Private palette');
  assert.equal(doc.shapes.find((s) => s.id === 'button').fill, '#117799');
  assert.equal(db.prepare("SELECT count(*) AS n FROM relations WHERE kind='style'").get().n, 1);
  assert.ok(!viewPayload(doc).includes('Private palette'));
  assert.ok(viewPayload(doc).includes('#117799'));
  db.close();
});
test('SQLite projection and room checkpoint preserve fractional typography', () => {
  const db = new DatabaseSync(':memory:');
  const repo = storage(db);
  const doc = fixture();
  const label = doc.getMap('shapes').get('button');
  label.set('lineHeight', 1.65);
  label.set('letterSpacing', -0.035);
  repo.write('type', snapshot(doc), doc, true);
  const data = repo.read('type').data;
  const saved = data.shapes.find((s) => s.id === 'button');
  assert.equal(saved.lineHeight, 1.65);
  assert.equal(saved.letterSpacing, -0.035);
  const reopened = new LoroDoc();
  reopened.import(repo.load('type'));
  assert.deepEqual(toGraph(project(reopened)), toGraph(data));
  db.close();
});
test('prototype actions round-trip through SQLite graph rows and room checkpoints', () => {
  const db = new DatabaseSync(':memory:');
  const repo = storage(db);
  const doc = fixture();
  const label = doc.getMap('shapes').get('button');
  const interaction = { action: 'overlay', position: 'bottom', dismissOutside: false };
  label.set('interaction', interaction);
  repo.write('prototype', snapshot(doc), doc, true);
  const graph = toGraph(repo.read('prototype').data);
  const props = graph.entities.find((e) => e.id === 'shape:button').properties;
  assert.deepEqual(props.interaction, interaction);
  assert.equal(props.to, undefined);
  assert.equal(graph.relations.find((r) => r.kind === 'to').target, 'shape:frame');
  const copy = new LoroDoc();
  copy.import(repo.load('prototype'));
  assert.deepEqual(toGraph(project(copy)), graph);
  label.delete('to');
  label.set('interaction', { action: 'back' });
  repo.write('prototype', snapshot(doc), doc);
  const updated = toGraph(repo.read('prototype').data);
  assert.equal(
    updated.relations.some((r) => r.kind === 'to'),
    false,
  );
  assert.deepEqual(updated, toGraph(project(doc)));
  db.close();
});
test('view links remove hidden overlay destinations and keep standalone actions', () => {
  const doc = fixture();
  const frame = doc.getMap('shapes').get('frame');
  frame.set('hidden', true);
  const button = doc.getMap('shapes').get('button');
  button.delete('parent');
  button.set('interaction', { action: 'overlay', position: 'left' });
  const visible = () => JSON.parse(viewPayload(project(doc)));
  const view = visible();
  assert.equal(
    view.relations.some((r) => r.kind === 'to'),
    false,
  );
  assert.equal(view.entities.find((e) => e.id === 'shape:button').properties.interaction, undefined);
  button.delete('to');
  button.set('interaction', { action: 'close' });
  assert.deepEqual(visible().entities.find((e) => e.id === 'shape:button').properties.interaction, {
    action: 'close',
  });
});
test('object comment anchors remain normalized through geometry-only updates and stay out of view links', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    doc = fixture();
  const row = doc.getMap('shapes').setContainer('thread', new LoroMap());
  for (const [k, v] of Object.entries({
    kind: 'comment',
    text: 'Internal note',
    z: 4,
    ink: '#111111',
    fill: '#aaaaaa',
    size: 16,
    geometry: { x: 30, y: 40, width: 28, height: 28, angle: 0 },
    anchor: 'button',
    pin: { u: 0.3, v: 0.4 },
  }))
    row.set(k, v);
  repo.write('pins', snapshot(doc), doc, true);
  const old = doc.frontiers();
  doc.getMap('shapes').get('button').set('geometry', { x: 40, y: 80, width: 200, height: 120, angle: 1 });
  repo.write('pins', snapshot(doc), doc, false, old);
  const result = repo.read('pins').data;
  assert.deepEqual(toGraph(result), toGraph(project(doc)));
  assert.deepEqual(result.shapes.find((s) => s.kind === 'comment').pin, { u: 0.3, v: 0.4 });
  assert.equal(
    db.prepare("SELECT target FROM relations WHERE room='pins' AND kind='anchor'").get().target,
    'shape:button',
  );
  assert.ok(!viewPayload(result).includes('Internal note'));
  assert.ok(!viewPayload(result).includes('shape:thread'));
  db.close();
});
test('auto layout sizing and padding survive geometry updates without flattening the child', () => {
  const d = fixture(),
    db = new DatabaseSync(':memory:'),
    repo = storage(db);
  const f = d.getMap('shapes').get('frame'),
    button = d.getMap('shapes').get('button');
  f.set('layout', 'grid');
  f.set('sizingY', 'hug');
  f.set('rowGap', 24);
  f.set('insets', { top: 12, right: 22, bottom: 10, left: 8 });
  button.set('sizingX', 'fill');
  repo.write('layout', snapshot(d), d, true);
  const prior = d.frontiers();
  f.set('geometry', { x: 2, y: 5, width: 720, height: 200, angle: 0 });
  repo.write('layout', snapshot(d), d, false, prior);
  const result = repo.read('layout').data;
  assert.deepEqual(toGraph(result), toGraph(project(d)));
  assert.equal(result.shapes.find((s) => s.id === 'button').width, 100);
  assert.equal(result.shapes.find((s) => s.id === 'button').sizingX, 'fill');
  db.close();
});
test('typography is a reusable typed entity and review links flatten the effective values', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    doc = fixture();
  const style = doc.getMap('textStyles').ensureMergeableMap('title');
  for (const [k, v] of Object.entries({
    name: 'Private headlines',
    size: 32,
    font: 'Georgia',
    bold: true,
    lineHeight: 1.4,
    letterSpacing: 0.01,
  }))
    style.set(k, v);
  doc.getMap('shapes').get('button').set('textStyle', 'title');
  repo.write('design', snapshot(doc), doc, true);
  const data = repo.read('design').data;
  assert.equal(data.shapes.find((s) => s.id === 'button').size, 32);
  assert.equal(
    db.prepare("SELECT target FROM relations WHERE room='design' AND kind='textStyle'").get().target,
    'textStyle:title',
  );
  assert.equal(data.textStyles[0].name, 'Private headlines');
  const payload = viewPayload(data);
  assert.equal(payload.includes('Private headlines'), false);
  assert.equal(payload.includes('textStyle:title'), false);
  assert.equal(JSON.parse(payload).entities.find((e) => e.id === 'shape:button').properties.font, 'Georgia');
  style.set('size', 42);
  repo.write('design', snapshot(doc), doc);
  assert.deepEqual(toGraph(repo.read('design').data), toGraph(project(doc)));
  assert.equal(repo.read('design').data.shapes.find((s) => s.id === 'button').size, 42);
  db.close();
});
test('view links retain viewport and fixed layers while saving original geometry', () => {
  const d = fixture(),
    db = new DatabaseSync(':memory:'),
    repo = storage(db);
  d.getMap('shapes').get('frame').set('viewportHeight', 70);
  d.getMap('shapes').get('button').set('fixedOnScroll', true);
  repo.write('scroll', snapshot(d), d, true);
  const view = JSON.parse(viewPayload(repo.read('scroll').data));
  const frame = view.entities.find((e) => e.id === 'shape:frame').properties;
  assert.equal(frame.height, 100);
  assert.equal(frame.viewportHeight, 70);
  assert.equal(view.entities.find((e) => e.id === 'shape:button').properties.fixedOnScroll, true);
  db.close();
});
test('variant set definitions and source relations survive geometry updates but stay out of public reviews', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = fixture();
  doc.getMap('variantSets').set('cta', { name: 'Private CTA', axes: ['State', 'Theme'], kind: 'button' });
  const button = doc.getMap('shapes').get('button');
  button.set('library', true);
  button.set('variantSet', 'cta');
  button.set('variantValues', ['Active', 'Ocean']);
  const second = doc.getMap('shapes').setContainer('second', new LoroMap());
  for (const [key, value] of Object.entries(button.toJSON())) second.set(key, value);
  second.set('variantValues', ['Idle', 'Ocean']);
  second.set('fill', '#147552');
  const instance = doc.getMap('shapes').setContainer('instance', new LoroMap());
  for (const [key, value] of Object.entries(button.toJSON()))
    if (!['library', 'variantSet', 'variantValues'].includes(key)) instance.set(key, value);
  instance.set('instanceOf', 'second');
  instance.set('text', 'Local copy');
  instance.set('overrides', ['text']);
  store.write('design', snapshot(doc), doc, true);
  assert.equal(
    db
      .prepare(
        "select count(*) as n from relations where room='design' and kind='variantSet' and target='variantSet:cta'",
      )
      .get().n,
    2,
  );
  const previous = doc.frontiers();
  second.set('geometry', { x: 80, y: 125, width: 270, height: 100, angle: 0 });
  store.write('design', snapshot(doc), doc, false, previous);
  const read = store.read('design').data;
  assert.deepEqual(toGraph(read), toGraph(project(doc)));
  assert.deepEqual(read.variantSets, [
    { id: 'cta', name: 'Private CTA', kind: 'button', axes: ['State', 'Theme'] },
  ]);
  const plain = viewPayload(read);
  assert.doesNotMatch(plain, /Private CTA|variantSet|variantValues|Ocean|instanceOf/);
  const resolved = JSON.parse(plain).entities.find((v) => v.id === 'shape:instance').properties;
  assert.equal(resolved.text, 'Local copy');
  assert.equal(resolved.fill, '#147552');
  instance.set('instanceOf', 'button');
  store.write('design', snapshot(doc), doc);
  assert.equal(store.read('design').data.shapes.find((s) => s.id === 'instance').fill, '#ffffff');
  const revision = store.read('design').revision;
  button.set('variantValues', ['Bad']);
  assert.throws(() => store.write('design', snapshot(doc), doc));
  assert.equal(store.read('design').revision, revision);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  db.close();
  doc.free();
});
test('independent variant axes merge into a single stored instance relationship and remain private on review', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = fixture();
  doc.getMap('variantSets').set('cta', { name: 'Private theme', axes: ['State', 'Glaze'], kind: 'button' });
  const shapes = doc.getMap('shapes');
  const original = shapes.get('button');
  for (const [i, state] of ['Idle', 'Active', 'Idle', 'Active'].entries()) {
    const source = shapes.setContainer('m' + i, new LoroMap());
    for (const [k, v] of Object.entries(original.toJSON())) source.set(k, v);
    source.set('library', true);
    source.set('variantSet', 'cta');
    source.set('variantValues', [state, i < 2 ? 'Pine' : 'Ink']);
    source.set('fill', ['#112233', '#223344', '#334455', '#445566'][i]);
  }
  original.set('instanceOf', 'm0');
  original.set('overrides', ['text']);
  store.write('design', snapshot(doc), doc, true);
  const left = doc.fork(),
    right = doc.fork();
  left.getMap('shapes').get('button').ensureMergeableMap('variantPicks').set('0', ['cta', 'Active']);
  right.getMap('shapes').get('button').ensureMergeableMap('variantPicks').set('1', ['cta', 'Ink']);
  doc.import(snapshot(left));
  doc.import(snapshot(right));
  store.write('design', snapshot(doc), doc);
  const data = store.read('design').data;
  const target = data.shapes.find((s) => s.id === 'button');
  assert.equal(target.instanceOf, 'm3');
  assert.equal(target.fill, '#445566');
  assert.equal(
    db
      .prepare(
        "select target from relations where room='design' and source='shape:button' and kind='instanceOf'",
      )
      .get().target,
    'shape:m3',
  );
  assert.doesNotMatch(JSON.stringify(toGraph(data)), /variantPicks/);
  assert.doesNotMatch(viewPayload(data), /variantPicks|Private theme|variantValues|instanceOf/);
  const restored = new LoroDoc();
  restored.import(store.load('design'));
  assert.deepEqual(toGraph(project(restored)), toGraph(data));
  const rev = store.read('design').revision;
  doc.getMap('shapes').get('button').ensureMergeableMap('variantPicks').set('0', ['cta', 123]);
  assert.throws(() => store.write('design', snapshot(doc), doc));
  assert.equal(store.read('design').revision, rev);
  for (const d of [doc, left, right, restored]) d.free();
  db.close();
});
test('color mode relationships survive SQLite reload and view links disclose only the effective colors', () => {
  const d = fixture(),
    db = new DatabaseSync(':memory:'),
    store = storage(db);
  d.getMap('styles').set('brand', { name: 'Primary', fill: '#ff33aa' });
  const button = d.getMap('shapes').get('button');
  button.set('style', 'brand');
  const mode = d.getMap('colorModes').ensureMergeableMap('night');
  mode.set('name', 'Private midnight');
  const values = mode.ensureMergeableMap('values');
  values.set('brand', '#aabbcc');
  d.getMap('shapes').get('frame').set('colorMode', 'night');
  store.write('design', snapshot(d), d, true);
  const data = store.read('design').data;
  assert.equal(data.shapes.find((s) => s.id === 'button').fill, '#aabbcc');
  assert.deepEqual(toGraph(project(d)), toGraph(data));
  assert.equal(
    db.prepare("select target from relations where kind='colorMode'").get().target,
    'colorMode:night',
  );
  const payload = viewPayload(data);
  assert.doesNotMatch(payload, /Private midnight|#ff33aa|colorMode|Primary/);
  assert.match(payload, /#aabbcc/);
  values.set('brand', '#006677');
  store.write('design', snapshot(d), d);
  const fresh = new LoroDoc();
  fresh.import(store.load('design'));
  assert.deepEqual(toGraph(project(fresh)), toGraph(store.read('design').data));
  values.set('brand', 'broken');
  assert.throws(() => store.write('design', snapshot(d), d));
  assert.equal(store.read('design').revision, 2);
  db.close();
  fresh.free();
  d.free();
});

test('a base-mode instance of a themed component keeps its own paint in SQL and review views', () => {
  const d = fixture(),
    db = new DatabaseSync(':memory:'),
    store = storage(db);
  const shapes = d.getMap('shapes');
  const original = shapes.get('button');
  original.set('library', true);
  original.set('style', 'accent');
  d.getMap('styles').set('accent', { name: 'Private paint', fill: '#123456' });
  const mode = d.getMap('colorModes').ensureMergeableMap('dim');
  mode.set('name', 'Private color mode');
  mode.ensureMergeableMap('values').set('accent', '#f1e2d3');
  shapes.get('frame').set('colorMode', 'dim');
  const copy = shapes.setContainer('copy', new LoroMap());
  for (const [k, v] of Object.entries(original.toJSON()))
    if (!['library', 'style', 'parent', 'to'].includes(k)) copy.set(k, v);
  copy.set('instanceOf', 'button');
  store.write('design', snapshot(d), d, true);
  function verify(color) {
    const row = store.read('design').data;
    assert.equal(row.shapes.find((s) => s.id === 'button').fill, '#f1e2d3');
    assert.equal(row.shapes.find((s) => s.id === 'copy').fill, color);
    const payload = viewPayload(row);
    assert.doesNotMatch(payload, /Private|instanceOf|colorMode/);
    assert.equal(JSON.parse(payload).entities.find((e) => e.id === 'shape:copy').properties.fill, color);
  }
  verify('#123456');
  copy.set('parent', 'frame');
  store.write('design', snapshot(d), d);
  verify('#f1e2d3');
  copy.delete('parent');
  store.write('design', snapshot(d), d);
  verify('#123456');
  db.close();
  d.free();
});

test('named flow starts persist on frames, travel to live reviews and reject invalid updates atomically', () => {
  const d = fixture(),
    db = new DatabaseSync(':memory:'),
    store = storage(db);
  const frame = d.getMap('shapes').get('frame');
  frame.set('flowName', 'Boarding pass');
  store.write('ferry', snapshot(d), d, true);
  const initial = store.read('ferry');
  assert.equal(initial.data.shapes.find((s) => s.id === 'frame').flowName, 'Boarding pass');
  assert.match(viewPayload(initial.data), /Boarding pass/);
  const copy = new LoroDoc();
  copy.import(store.load('ferry'));
  assert.deepEqual(toGraph(project(copy)), toGraph(initial.data));
  frame.set('hidden', true);
  store.write('ferry', snapshot(d), d);
  assert.doesNotMatch(viewPayload(store.read('ferry').data), /Boarding pass/);
  frame.set('flowName', ' '.repeat(2));
  assert.throws(() => store.write('ferry', snapshot(d), d));
  frame.set('flowName', 'First');
  d.getMap('shapes').get('button').set('flowName', 'Bad');
  assert.throws(() => store.write('ferry', snapshot(d), d));
  assert.equal(store.read('ferry').revision, 2);
  assert.equal(store.read('ferry').data.shapes.find((s) => s.id === 'frame').flowName, 'Boarding pass');
  copy.free();
  d.free();
  db.close();
});
test('animated prototype links retain a single destination and hide settings for a hidden target', () => {
  const d = fixture(),
    db = new DatabaseSync(':memory:'),
    store = storage(db);
  const button = d.getMap('shapes').get('button');
  const transition = { effect: 'move-up', duration: 300, easing: 'ease-out' };
  const action = { action: 'navigate', transition };
  button.delete('parent');
  button.set('interaction', action);
  store.write('intro', snapshot(d), d, true);
  const projected = () => store.read('intro').data;
  assert.deepEqual(projected().shapes.find((s) => s.id === 'button').interaction, action);
  assert.equal(db.prepare("select count(*) as n from relations where kind='to'").get().n, 1);
  assert.match(viewPayload(projected()), /move-up/);
  d.getMap('shapes').get('frame').set('hidden', true);
  store.write('intro', snapshot(d), d);
  assert.doesNotMatch(viewPayload(projected()), /interaction|move-up/);
  button.set('interaction', { action: 'navigate', transition: { ...transition, duration: 0 } });
  assert.throws(() => store.write('intro', snapshot(d), d));
  assert.equal(store.read('intro').revision, 2);
  db.close();
  d.free();
});
test('smart links and names persist, retract hidden matches and reject invalid overlay effects', () => {
  const d = fixture(),
    db = new DatabaseSync(':memory:'),
    store = storage(db);
  const shapes = d.getMap('shapes'),
    button = shapes.get('button');
  const dest = shapes.setContainer('target', new LoroMap());
  for (const [k, v] of Object.entries(shapes.get('frame').toJSON())) dest.set(k, v);
  const part = shapes.setContainer('copy', new LoroMap());
  for (const [k, v] of Object.entries(button.toJSON())) if (k !== 'to') part.set(k, v);
  part.set('parent', 'target');
  part.set('name', 'Checkout');
  button.set('name', 'Checkout');
  button.set('to', 'target');
  const transition = { effect: 'smart', duration: 425, easing: 'linear' };
  button.set('interaction', { action: 'navigate', transition });
  store.write('design', snapshot(d), d, true);
  const stored = () => store.read('design').data;
  assert.deepEqual(stored().shapes.find((s) => s.id === 'button').interaction.transition, transition);
  assert.equal(stored().shapes.filter((s) => s.name === 'Checkout').length, 2);
  assert.match(viewPayload(stored()), /smart/);
  const copy = new LoroDoc();
  copy.import(store.load('design'));
  assert.deepEqual(toGraph(project(copy)), toGraph(stored()));
  dest.set('hidden', true);
  store.write('design', snapshot(d), d);
  assert.doesNotMatch(viewPayload(stored()), /smart|shape:copy/);
  button.set('interaction', { action: 'swap', transition });
  assert.throws(() => store.write('design', snapshot(d), d));
  assert.equal(store.read('design').revision, 2);
  db.close();
  d.free();
  copy.free();
});

test('prototype values, assignments and both conditional paths round-trip together or fail atomically', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    doc = fixture();
  const shapes = doc.getMap('shapes'),
    other = shapes.setContainer('other', new LoroMap());
  for (const [k, v] of Object.entries(shapes.get('frame').toJSON())) other.set(k, v);
  const variable = doc.getMap('variables').ensureMergeableMap('count');
  variable.set('name', 'Tickets');
  variable.set('initial', 1);
  const button = shapes.get('button');
  button.set('displayVariable', 'count');
  button.set('assignment', { variable: 'count', op: 'add', value: 1 });
  const branch = { variable: 'count', op: 'gt', value: 2, otherwise: 'other' };
  button.set('condition', branch);
  const original = snapshot(doc);
  repo.write('cart', original, doc, true);
  assert.deepEqual(toGraph(repo.read('cart').data), toGraph(project(doc)));
  const restored = new LoroDoc();
  restored.import(repo.load('cart'));
  assert.deepEqual(toGraph(project(restored)), toGraph(project(doc)));
  const links = db.prepare("select kind,target from relations where source='shape:button'").all();
  for (const kind of ['testVariable', 'assignVariable', 'displayVariable'])
    assert.equal(links.find((r) => r.kind === kind)?.target, 'variable:count');
  assert.equal(links.find((r) => r.kind === 'otherwise')?.target, 'shape:other');
  assert.equal(links.find((r) => r.kind === 'to')?.target, 'shape:frame');
  const before = doc.frontiers();
  button.set('geometry', { x: 80, y: 125, width: 270, height: 100, angle: 0 });
  const moved = snapshot(doc);
  repo.write('cart', moved, doc, false, before);
  assert.deepEqual(toGraph(repo.read('cart').data), toGraph(project(doc)));
  for (const patch of [
    { variable: 'missing' },
    { value: '2' },
    { otherwise: 'button' },
    { otherwise: 'frame' },
    { op: 'run' },
  ]) {
    button.set('condition', { ...branch, ...patch });
    assert.throws(() => repo.write('cart', snapshot(doc), doc));
  }
  button.set('condition', branch);
  variable.set('initial', false);
  assert.throws(() => repo.write('cart', snapshot(doc), doc));
  assert.equal(repo.read('cart').revision, 2);
  assert.deepEqual(repo.load('cart'), moved);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  db.close();
});

test('multi-step prototype writes persist with queryable binding slots across moves, reorders and invalid edits', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    doc = fixture();
  const shapes = doc.getMap('shapes'),
    button = shapes.get('button');
  const other = shapes.setContainer('other', new LoroMap());
  for (const [k, v] of Object.entries(shapes.get('frame').toJSON())) other.set(k, v);
  for (const [id, initial] of [
    ['seats', 0],
    ['ticket', false],
    ['guest', 'New'],
  ]) {
    const v = doc.getMap('variables').ensureMergeableMap(id);
    v.set('name', id.toUpperCase());
    v.set('initial', initial);
  }
  const assignment = {
    variable: 'seats',
    op: 'set',
    value: 1,
    then: [
      { variable: 'ticket', op: 'toggle' },
      { variable: 'seats', op: 'add', value: 1 },
    ],
  };
  const condition = {
    variable: 'ticket',
    op: 'eq',
    value: true,
    otherwise: 'other',
    match: 'any',
    tests: [
      { variable: 'seats', op: 'gte', value: 2 },
      { variable: 'guest', op: 'eq', value: 'New' },
    ],
  };
  button.set('assignment', assignment);
  button.set('condition', condition);
  repo.write('passes', snapshot(doc), doc, true);
  const edges = () =>
    Object.fromEntries(
      db
        .prepare("select kind,target from relations where source='shape:button'")
        .all()
        .map((row) => [row.kind, row.target]),
    );
  assert.equal(edges()['assignVariable:1'], 'variable:ticket');
  assert.equal(edges()['assignVariable:2'], 'variable:seats');
  assert.equal(edges()['testVariable:2'], 'variable:guest');
  const raw = JSON.parse(
    db.prepare("select properties from entities where id='shape:button'").get().properties,
  );
  assert.doesNotMatch(JSON.stringify(raw), /ticket|seats|guest|other/);
  assert.equal(raw.condition.match, 'any');
  const previous = doc.frontiers();
  button.set('geometry', { x: 120, y: 20, width: 160, height: 80, angle: 0 });
  repo.write('passes', snapshot(doc), doc, false, previous);
  const swapped = { ...assignment, then: [...assignment.then].reverse() };
  button.set('assignment', swapped);
  const good = snapshot(doc);
  repo.write('passes', good, doc);
  assert.equal(edges()['assignVariable:1'], 'variable:seats');
  assert.equal(edges()['assignVariable:2'], 'variable:ticket');
  assert.deepEqual(toGraph(repo.read('passes').data), toGraph(project(doc)));
  const restored = new LoroDoc();
  restored.import(repo.load('passes'));
  assert.deepEqual(toGraph(project(restored)), toGraph(project(doc)));
  for (const patch of [
    { match: 'none' },
    { tests: [] },
    { tests: [{ variable: 'ticket', op: 'eq', value: 'true' }] },
    { tests: [{ variable: 'unknown', op: 'eq', value: true }] },
  ]) {
    button.set('condition', { ...condition, ...patch });
    assert.throws(() => repo.write('passes', snapshot(doc), doc));
  }
  button.set('condition', condition);
  button.set('assignment', { ...assignment, then: [{ variable: 'ticket', op: 'add', value: 1 }] });
  assert.throws(() => repo.write('passes', snapshot(doc), doc));
  assert.equal(repo.read('passes').revision, 3);
  assert.deepEqual(repo.load('passes'), good);
  button.set('assignment', { variable: 'seats', op: 'add', value: 2 });
  button.set('condition', { variable: 'ticket', op: 'eq', value: true, otherwise: 'other' });
  repo.write('passes', snapshot(doc), doc);
  assert.equal(edges()['assignVariable:1'], undefined);
  assert.equal(edges()['testVariable:2'], undefined);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  assert.deepEqual(toGraph(repo.read('passes').data), toGraph(project(doc)));
  db.close();
  doc.free();
  restored.free();
});

test('v1 rooms and immutable checkpoints read under the current contract without losing IDs or history', async () => {
  const { roomVersions } = await import('../dist/versions.js');
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = fixture();
  const body = snapshot(doc);
  store.write('desk', body, doc, true);
  const versions = roomVersions(db, store);
  const saved = versions.save('desk', 'Before upgrade');
  const original = JSON.parse(versions.read('desk', saved.id));
  const previous = JSON.stringify({ ...original, contract: 'studio.board/1' });
  db.prepare('update boards set contract=?').run('studio.board/1');
  db.prepare('update versions set graph=?').run(previous);
  assert.deepEqual(JSON.parse(versions.read('desk', saved.id)), original);
  assert.equal(db.prepare('select graph from versions').get().graph, previous);
  assert.deepEqual(store.load('desk'), body);
  assert.equal(store.read('desk').revision, 1);
  assert.deepEqual(toGraph(store.read('desk').data), original);
  const from = doc.frontiers();
  doc.getMap('shapes').get('button').set('geometry', { x: 7, y: 8, width: 70, height: 30, angle: 0 });
  store.write('desk', snapshot(doc), doc, false, from);
  assert.equal(db.prepare('select contract from boards').get().contract, 'foldot.board/1');
  assert.equal(store.read('desk').revision, 2);
  assert.deepEqual(JSON.parse(versions.read('desk', saved.id)), original);
  db.prepare('update boards set contract=?').run('studio.board/2');
  assert.throws(() => store.read('desk'), /Unknown board contract/);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  db.close();
  doc.free();
});

test('wire bends survive SQL projection and snapshots, reset cleanly and reject invalid writes atomically', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = fixture();
  const link = doc.getMap('shapes').setContainer('review', new LoroMap());
  for (const [k, v] of Object.entries({
    kind: 'wire',
    z: 3,
    geometry: { x: 0, y: 0, width: 1, height: 1, angle: 0 },
    ink: '#222222',
    fill: '#ffffff',
    size: 14,
    text: 'Proof',
    routing: 'curve',
    from: 'frame',
    to: 'button',
    bend: -57.5,
    arrowheads: 'both',
    startTip: 'circle',
    endTip: 'arrow',
    dash: 'dash-dot',
    weight: 4,
    stroke: '#ea9210',
  }))
    link.set(k, v);
  const good = snapshot(doc);
  store.write('review', good, doc, true);
  const orig = toGraph(store.read('review').data);
  assert.deepEqual(orig, toGraph(project(doc)));
  assert.equal(orig.entities.find((s) => s.id === 'shape:review').properties.bend, -57.5);
  for (const bad of [false, '1', 10001, -10001]) {
    link.set('bend', bad);
    assert.throws(() => store.write('review', snapshot(doc), doc));
  }
  link.delete('bend');
  for (const [name, value] of [
    ['arrowheads', 'diagonal'],
    ['startTip', 'unavailable'],
    ['endTip', false],
    ['endTip', { name: 'bar' }],
    ['dash', 'broken'],
    ['weight', 0],
    ['stroke', 'pink'],
  ]) {
    const before = link.get(name);
    link.set(name, value);
    assert.throws(() => store.write('review', snapshot(doc), doc));
    link.set(name, before);
  }
  const button = doc.getMap('shapes').get('button');
  button.set('startTip', 'bar');
  assert.throws(() => store.write('review', snapshot(doc), doc));
  button.delete('startTip');
  doc.getMap('shapes').get('button').set('bend', 9);
  assert.throws(() => store.write('review', snapshot(doc), doc));
  assert.deepEqual(store.load('review'), good);
  assert.equal(store.read('review').revision, 1);
  doc.getMap('shapes').get('button').delete('bend');
  store.write('review', snapshot(doc), doc);
  const after = toGraph(store.read('review').data);
  assert.deepEqual(after.relations, orig.relations);
  const props = after.entities.find((s) => s.id === 'shape:review').properties;
  assert.deepEqual(
    [props.dash, props.weight, props.arrowheads, props.stroke],
    ['dash-dot', 4, 'both', '#ea9210'],
  );
  assert.deepEqual([props.startTip, props.endTip], ['circle', 'arrow']);
  const reopened = new LoroDoc();
  reopened.import(store.load('review'));
  assert.deepEqual(toGraph(project(reopened)), after);
  reopened.free();
  link.set('startTip', 'diamond');
  link.delete('endTip');
  store.write('review', snapshot(doc), doc);
  const updated = toGraph(store.read('review').data).entities.find((s) => s.id === 'shape:review').properties;
  assert.equal(updated.startTip, 'diamond');
  assert.equal(updated.arrowheads, 'both');
  assert.equal('endTip' in updated, false);
  assert.equal('bend' in after.entities.find((s) => s.id === 'shape:review').properties, false);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  db.close();
  doc.free();
});

test('waypoints and label distance persist as wire properties with atomic rollback on malformed values', () => {
  const db = new DatabaseSync(':memory:'),
    store = storage(db),
    doc = fixture();
  const link = doc.getMap('shapes').setContainer('route', new LoroMap());
  for (const [k, v] of Object.entries({
    kind: 'wire',
    z: 3,
    geometry: { x: 0, y: 0, width: 1, height: 1, angle: 0 },
    ink: '#222222',
    fill: '#ffffff',
    size: 14,
    text: 'Route',
    routing: 'curve',
    from: 'frame',
    to: 'button',
    waypoints: [
      [-41, 14.2],
      [32, -51],
    ],
    labelPercent: 21,
    fromPort: 'right',
    toPort: 'top',
    autoRoute: true,
  }))
    link.set(k, v);
  const good = snapshot(doc);
  store.write('map', good, doc, true);
  const graph = toGraph(store.read('map').data);
  const expected = graph.entities.find((s) => s.id === 'shape:route').properties;
  assert.deepEqual(expected.waypoints, [
    [-41, 14.2],
    [32, -51],
  ]);
  assert.equal(expected.labelPercent, 21);
  assert.deepEqual([expected.fromPort, expected.toPort], ['right', 'top']);
  assert.equal(expected.autoRoute, true);
  const copy = new LoroDoc();
  copy.import(store.load('map'));
  assert.deepEqual(toGraph(project(copy)), graph);
  for (const [key, bad] of [
    ['waypoints', []],
    ['waypoints', [[0]]],
    ['waypoints', [[1, 2, 3]]],
    ['waypoints', [['0', 1]]],
    ['waypoints', Array(33).fill([0, 1])],
    ['labelPercent', 1],
    ['labelPercent', 40.5],
    ['labelPercent', 96],
    ['autoRoute', 'yes'],
    ['fromPort', 'north'],
    ['toPort', {}],
    ['toPort', { u: 1, v: 1.2 }],
    ['fromPort', { u: 0, v: -0.2 }],
    ['fromPort', { u: '0', v: 0.1 }],
    ['fromPort', { u: 0, v: 0.25, side: 'top' }],
  ]) {
    link.set(key, bad);
    assert.throws(() => store.write('map', snapshot(doc), doc));
    assert.deepEqual(store.load('map'), good);
    link.set(key, expected[key]);
  }
  const edited = doc.frontiers();
  link.set('fromPort', { u: 0.24, v: 1 });
  link.set('toPort', { u: 0, v: 0.33 });
  store.write('map', snapshot(doc), doc, false, edited);
  const updated = toGraph(store.read('map').data);
  const ports = updated.entities.find((e) => e.id === 'shape:route').properties;
  assert.deepEqual(ports.fromPort, { u: 0.24, v: 1 });
  assert.deepEqual(ports.toPort, { u: 0, v: 0.33 });
  assert.deepEqual(updated.relations, graph.relations);
  const restored = new LoroDoc();
  restored.import(store.load('map'));
  assert.deepEqual(toGraph(project(restored)), updated);
  restored.free();
  const start = doc.frontiers();
  link.delete('waypoints');
  link.delete('labelPercent');
  link.delete('fromPort');
  link.delete('toPort');
  link.delete('autoRoute');
  store.write('map', snapshot(doc), doc, false, start);
  const after = store.read('map');
  assert.equal(after.revision, 3);
  assert.deepEqual(toGraph(after.data).relations, graph.relations);
  const wire = after.data.shapes.find((s) => s.id === 'route');
  assert.equal(wire.waypoints, undefined);
  assert.equal(wire.labelPercent, undefined);
  assert.equal(wire.fromPort, undefined);
  assert.equal(wire.toPort, undefined);
  assert.equal(wire.autoRoute, undefined);
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
  db.close();
  doc.free();
  copy.free();
});
test('a diagram shape changes kind in the same SQL row while retaining typography, parent and prototype destination', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    doc = fixture();
  const s = doc.getMap('shapes').get('button');
  s.set('kind', 'rect');
  const label = doc.getMap('textStyles').ensureMergeableMap('heading');
  for (const [key, value] of Object.entries({
    name: 'Heading',
    size: 22,
    bold: true,
    lineHeight: 1.3,
    letterSpacing: 0,
  }))
    label.set(key, value);
  s.set('textStyle', 'heading');
  repo.write('flow', snapshot(doc), doc, true);
  const links = () =>
    db.prepare("SELECT source,kind,target FROM relations WHERE room='flow' ORDER BY kind,source").all();
  const before = links();
  assert.ok(before.some((r) => r.kind === 'textStyle'));
  const frontier = doc.frontiers();
  s.set('kind', 'diamond');
  repo.write('flow', snapshot(doc), doc, false, frontier);
  assert.deepEqual(links(), before);
  const current = repo.read('flow').data.shapes.find((item) => item.id === 'button');
  assert.equal(current.kind, 'diamond');
  assert.equal(current.size, 22);
  assert.equal(current.parent, 'frame');
  assert.equal(current.to, 'frame');
  assert.equal(
    db.prepare("SELECT type FROM entities WHERE room='flow' AND id='shape:button'").get().type,
    'diamond',
  );
  const reopened = new LoroDoc();
  reopened.import(repo.load('flow'));
  assert.deepEqual(toGraph(project(reopened)), toGraph(repo.read('flow').data));
  db.close();
});
test('a concurrent point count edit stays in history but never leaks onto a converted ellipse', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    doc = fixture();
  const s = doc.getMap('shapes').get('button');
  s.set('kind', 'star');
  s.set('sides', 5);
  repo.write('flow', snapshot(doc), doc, true);
  const peer = new LoroDoc();
  peer.import(snapshot(doc));
  const remote = peer.getMap('shapes').get('button');
  remote.set('sides', 8);
  remote.set('innerRadius', 0.32);
  s.set('kind', 'ellipse');
  s.delete('sides');
  doc.import(snapshot(peer));
  repo.write('flow', snapshot(doc), doc);
  const item = repo.read('flow').data.shapes.find((item) => item.id === 'button');
  assert.equal(item.kind, 'ellipse');
  assert.equal(item.sides, undefined);
  assert.equal(item.innerRadius, undefined);
  assert.equal(s.get('innerRadius'), 0.32);
  s.set('sides', 90);
  assert.throws(() => repo.write('flow', snapshot(doc), doc));
  assert.equal(repo.read('flow').revision, 2);
  db.close();
});

test('fit text stores the author setting and full text without persisting measured lines or sizes', () => {
  const db = new DatabaseSync(':memory:'),
    repo = storage(db),
    doc = fixture();
  const s = doc.getMap('shapes').get('button');
  s.set('kind', 'diamond');
  s.set('text', '编辑团队是否已经确认最终版式？');
  repo.write('flow', snapshot(doc), doc, true);
  const previous = doc.frontiers();
  s.set('fitText', true);
  repo.write('flow', snapshot(doc), doc, false, previous);
  const read = () => repo.read('flow').data.shapes.find((item) => item.id === 'button');
  assert.equal(read().fitText, true);
  assert.equal(read().size, 18);
  assert.equal(read().text, '编辑团队是否已经确认最终版式？');
  const props = JSON.parse(
    db.prepare("SELECT properties FROM entities WHERE room='flow' AND id='shape:button'").get().properties,
  );
  assert.equal(props.fitText, true);
  assert.equal(props.lines, undefined);
  assert.equal(props.size, 18);
  const reopened = new LoroDoc();
  reopened.import(repo.load('flow'));
  assert.deepEqual(toGraph(project(reopened)), toGraph(repo.read('flow').data));
  s.set('fitText', 'true');
  assert.throws(() => repo.write('flow', snapshot(doc), doc));
  assert.equal(repo.read('flow').revision, 2);
  s.delete('fitText');
  repo.write('flow', snapshot(doc), doc);
  assert.equal(read().fitText, undefined);
  assert.equal(read().to, 'frame');
  db.close();
});

test('layout grids are frame properties in SQLite and survive geometry updates and reloading while review omits them', () => {
  const db = new DatabaseSync(':memory:'),
    doc = fixture(),
    store = storage(db),
    restored = new LoroDoc();
  try {
    const frame = doc.getMap('shapes').get('frame');
    const first = snapshot(doc);
    store.write('grid-board', first, doc, true);
    const read = () => store.read('grid-board').data;
    const before = toGraph(reviewDocument(read()));
    const grids = [
      {
        kind: 'columns',
        count: 4,
        margin: 24,
        gutter: 16,
        alignment: 'stretch',
        opacity: 0.12,
        color: '#2865DF',
      },
      { kind: 'square', size: 8, hidden: true },
    ];
    frame.set('layoutGrids', grids);
    store.write('grid-board', snapshot(doc), doc);
    assert.deepEqual(toGraph(reviewDocument(read())), before);
    const sql = () =>
      JSON.parse(
        db.prepare("SELECT properties FROM entities WHERE room='grid-board' AND id='shape:frame'").get()
          .properties,
      );
    assert.deepEqual(sql().layoutGrids, grids);
    const previous = doc.frontiers();
    frame.set('geometry', { x: 0, y: 0, width: 640, height: 360, angle: 0 });
    store.write('grid-board', snapshot(doc), doc, false, previous);
    assert.deepEqual(sql().layoutGrids, grids);
    assert.equal(sql().width, 640);
    const reopened = storage(db);
    restored.import(reopened.load('grid-board'));
    assert.deepEqual(toGraph(project(restored)), toGraph(reopened.read('grid-board').data));
    assert.doesNotMatch(JSON.stringify(toGraph(reviewDocument(read()))), /layoutGrids|2865DF/);
    frame.delete('layoutGrids');
    store.write('grid-board', snapshot(doc), doc);
    assert.equal(sql().layoutGrids, undefined);
    assert.deepEqual(toGraph(read()).relations, before.relations);
  } finally {
    doc.free();
    restored.free();
    db.close();
  }
});
test('layout grids reject unknown fields, invalid numbers, non-frame owners and oversized stacks atomically', () => {
  const db = new DatabaseSync(':memory:'),
    doc = fixture(),
    store = storage(db);
  try {
    const original = snapshot(doc);
    store.write('poster', original, doc, true);
    for (const [id, stack] of [
      ['button', [{ kind: 'square', size: 8 }]],
      ['frame', []],
      ['frame', Array(9).fill({ kind: 'square', size: 8 })],
      ['frame', [{ kind: 'square', size: 0 }]],
      ['frame', [{ kind: 'square', size: 20, extra: 'bad' }]],
      ['frame', [{ kind: 'rows', alignment: 'stretch', count: 0, gutter: 12, margin: 4 }]],
    ]) {
      const copy = new LoroDoc();
      copy.import(original);
      copy.getMap('shapes').get(id).set('layoutGrids', stack);
      assert.throws(() => store.write('poster', snapshot(copy), copy));
      assert.equal(store.read('poster').revision, 1);
      assert.deepEqual(store.load('poster'), original);
      copy.free();
    }
  } finally {
    doc.free();
    db.close();
  }
});
