import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { storage } from './store.js';
import { importBoard, contract, toGraph } from '../dist/shared/contract.js';

// Save the validated, committed room graph. A checkpoint is immutable and never
// replaces the current room or publishes an edit to connected clients.
export function roomVersions(db: DatabaseSync, store: ReturnType<typeof storage>) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS versions (room TEXT NOT NULL REFERENCES boards(room) ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL, time INTEGER NOT NULL, revision INTEGER NOT NULL, graph TEXT NOT NULL CHECK(json_valid(graph)), PRIMARY KEY(room,id));CREATE INDEX IF NOT EXISTS version_order ON versions(room,time DESC)',
  );
  const list = db.prepare(
    'SELECT id,name,time,revision FROM versions WHERE room=? ORDER BY time DESC,rowid DESC',
  );
  const get = db.prepare('SELECT graph FROM versions WHERE room=? AND id=?');
  const insert = db.prepare('INSERT INTO versions(room,id,name,time,revision,graph) VALUES(?,?,?,?,?,?)');
  return {
    list: (room: string) => list.all(room),
    read(room: string, id: string) {
      const raw = get.get(room, id)?.graph as string | undefined;
      if (!raw) return;
      const graph = JSON.parse(raw);
      if (graph.contract === contract) return raw;
      // Preserve the saved version byte-for-byte on disk.
      return JSON.stringify(toGraph(importBoard(graph, graph.contract?.split('.')[0])));
    },
    save(room: string, name: string) {
      const state = store.read(room);
      if (!state) throw Error('Unknown room');
      const item = { id: randomUUID(), name, time: Date.now(), revision: state.revision };
      insert.run(room, item.id, name, item.time, state.revision, JSON.stringify(toGraph(state.data)));
      return item;
    },
  };
}
