import { DatabaseSync } from 'node:sqlite';
import { LoroDoc } from 'loro-crdt';
import { validate, project, toGraph, fromGraph, contract, type Graph } from '../dist/shared/contract.js';

export function storage(db: DatabaseSync) {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY,body BLOB NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS boards (room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, contract TEXT NOT NULL, revision INTEGER NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS entities (room TEXT NOT NULL REFERENCES boards(room) ON DELETE CASCADE,id TEXT NOT NULL,type TEXT NOT NULL, properties TEXT NOT NULL CHECK(json_valid(properties)), PRIMARY KEY(room,id));' +
      'CREATE INDEX IF NOT EXISTS by_type ON entities(room,type);' +
      "CREATE INDEX IF NOT EXISTS layout_links ON entities(room) WHERE json_extract(properties,'$.layoutLink') IS NOT NULL;" +
      'CREATE TABLE IF NOT EXISTS relations(room TEXT NOT NULL,source TEXT NOT NULL,kind TEXT NOT NULL,target TEXT NOT NULL, PRIMARY KEY(room,source,kind), FOREIGN KEY(room,source) REFERENCES entities(room,id) ON DELETE CASCADE, FOREIGN KEY(room,target) REFERENCES entities(room,id) ON DELETE CASCADE);' +
      'CREATE INDEX IF NOT EXISTS incoming ON relations(room,target,kind);',
  );
  const put = db.prepare(
    'INSERT INTO entities VALUES(?,?,?,?) ON CONFLICT(room,id) DO UPDATE SET type=excluded.type, properties=excluded.properties WHERE type<>excluded.type OR properties<>excluded.properties',
  );
  const link = db.prepare(
    'INSERT INTO relations VALUES(?,?,?,?) ON CONFLICT(room,source,kind) DO UPDATE SET target=excluded.target WHERE target<>excluded.target',
  );
  const drop = db.prepare('DELETE FROM entities WHERE room=? AND id=?');
  const unlink = db.prepare('DELETE FROM relations WHERE room=? AND source=? AND kind=?');
  const nodes = db.prepare('SELECT id,type,properties FROM entities WHERE room=? ORDER BY rowid');
  const edges = db.prepare('SELECT source AS "from",kind,target FROM relations WHERE room=? ORDER BY rowid');
  const head = db.prepare('SELECT contract,revision FROM boards WHERE room=?');
  function read(room: string) {
    const row = head.get(room);
    if (!row) return;
    // Earlier v1 installations used their original product namespace. Rebuild
    // using the current tag and validate all normalized entities and edges.
    if (row.contract !== contract && !/^[a-z][a-z0-9-]{1,39}\.board\/1$/.test(String(row.contract)))
      throw Error('Unknown board contract');
    const graph: Graph = {
      contract,
      entities: nodes
        .all(room)
        .map((r) => ({ ...r, properties: JSON.parse(String(r.properties)) })) as Graph['entities'],
      relations: edges.all(room) as Graph['relations'],
    };
    return { revision: Number(row.revision), data: fromGraph(graph) };
  }
  const lookup = db.prepare('SELECT type,properties FROM entities WHERE room=? AND id=?');
  const layoutLinks = db.prepare(
    "SELECT 1 FROM entities WHERE room=? AND json_extract(properties,'$.layoutLink') IS NOT NULL LIMIT 1",
  );
  const move = db.prepare('UPDATE entities SET properties=? WHERE room=? AND id=?');
  type Frontiers = ReturnType<LoroDoc['frontiers']>;
  // The caller supplies the exact frontier of the last committed room snapshot.
  // Accept only geometry-only diffs on existing map rows. All other changes
  // pass through the complete graph projection and relation validator.
  function positions(room: string, doc: LoroDoc, previous: Frontiers) {
    // A source move can also reposition linked screens on other pages.
    if (layoutLinks.get(room)) return;
    const diffs = doc.diff(previous, doc.frontiers(), true);
    if (!diffs.length || diffs.length > 256 || head.get(room)?.contract !== contract) return;
    const result: { id: string; properties: string }[] = [];
    for (const [container, diff] of diffs) {
      if (diff.type !== 'map' || Object.keys(diff.updated).length !== 1 || !diff.updated.geometry) return;
      const path = doc.getPathToContainer(container);
      if (!path || path.length !== 2 || path[0] !== 'shapes' || typeof path[1] !== 'string') return;
      const geometry = diff.updated.geometry;
      if (typeof geometry !== 'object' || Object.keys(geometry).sort().join(',') !== 'angle,height,width,x,y')
        return;
      const id = 'shape:' + path[1],
        row = lookup.get(room, id);
      if (!row || row.type === 'wire') return;
      const properties = { ...JSON.parse(String(row.properties)), ...geometry };
      // A variable action spans the object row and its relation rows. Validate
      // the complete graph instead of treating its partial properties as a shape.
      if (properties.assignment || properties.condition) return;
      validate({ version: 1, title: '', shapes: [{ ...properties, id: path[1], kind: row.type }] });
      result.push({ id, properties: JSON.stringify(properties) });
    }
    return result;
  }
  function write(room: string, body: Uint8Array, doc: LoroDoc, create = false, previous?: Frontiers) {
    const changed = !create && previous ? positions(room, doc, previous) : undefined;
    const graph = changed ? undefined : toGraph(project(doc));
    db.exec('BEGIN IMMEDIATE');
    try {
      if (create) db.prepare('INSERT INTO rooms(id,body) VALUES (?,?)').run(room, body);
      else if (!db.prepare('UPDATE rooms SET body=? WHERE id=?').run(body, room).changes)
        throw Error('Unknown room');
      db.prepare(
        'INSERT INTO boards VALUES(?,?,1) ON CONFLICT(room) DO UPDATE SET contract=excluded.contract,revision=revision+1',
      ).run(room, contract);
      if (changed) {
        for (const item of changed)
          if (move.run(item.properties, room, item.id).changes !== 1) throw Error('Missing shape');
      } else if (graph) {
        const keep = new Set(graph.entities.map((s) => s.id));
        for (const row of db.prepare('SELECT id FROM entities WHERE room=?').all(room))
          if (!keep.has(String(row.id))) drop.run(room, row.id);
        for (const e of graph.entities) put.run(room, e.id, e.type, JSON.stringify(e.properties));
        const slots = new Set(graph.relations.map((r) => r.from + '/' + r.kind));
        for (const r of edges.all(room))
          if (!slots.has(r.from + '/' + r.kind)) unlink.run(room, r.from, r.kind);
        for (const r of graph.relations) link.run(room, r.from, r.kind, r.target);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  const get = db.prepare('SELECT body FROM rooms WHERE id=?');
  function load(room: string) {
    const body = get.get(room)?.body as Uint8Array | undefined;
    if (body && !head.get(room)) {
      // Upgrade existing rooms on first access, keeping their exact operation history.
      const doc = new LoroDoc();
      try {
        doc.import(body);
        write(room, body, doc);
      } finally {
        doc.free();
      }
    }
    return body;
  }
  return { read, write, load };
}
