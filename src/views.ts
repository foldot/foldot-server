import type { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { foldedTopics, descendants, toGraph, type DocumentData } from '../dist/shared/contract.js';

// The viewer receives a current-state projection, never a collaboration checkpoint.
export function viewPayload(data: DocumentData) {
  const hidden = descendants(
    data.shapes,
    data.shapes.filter((s) => s.hidden || s.kind === 'comment').map((s) => s.id),
  );
  for (const id of foldedTopics(data.shapes)) hidden.add(id);
  const shapes = data.shapes
    .filter((s) => !hidden.has(s.id) && !(s.kind === 'wire' && (hidden.has(s.from!) || hidden.has(s.to!))))
    .map((s) => ({
      ...s,
      to: s.to && hidden.has(s.to) ? undefined : s.to,
      interaction: s.to && hidden.has(s.to) ? undefined : s.interaction,
      instanceOf: undefined,
      overrides: undefined,
      style: undefined,
      colorMode: undefined,
      textStyle: undefined,
      variantSet: undefined,
      variantValues: undefined,
      library: undefined,
      props: undefined,
      component: undefined,
    }));
  return JSON.stringify(
    toGraph({
      ...data,
      styles: undefined,
      colorModes: undefined,
      textStyles: undefined,
      variantSets: undefined,
      shapes,
    }),
  );
}
export function viewLinks(db: DatabaseSync) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS view_links(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,token TEXT NOT NULL UNIQUE)',
  );
  const find = db.prepare('SELECT room FROM view_links WHERE token=?');
  const current = db.prepare('SELECT token FROM view_links WHERE room=?');
  const put = db.prepare('INSERT INTO view_links(room,token) VALUES(?,?)');
  const drop = db.prepare('DELETE FROM view_links WHERE room=?');
  return {
    resolve: (token: string) => find.get(token)?.room as string | undefined,
    enable(room: string) {
      const active = current.get(room)?.token;
      if (active) return String(active);
      const token = randomBytes(24).toString('hex');
      put.run(room, token);
      return token;
    },
    revoke(room: string) {
      drop.run(room);
    },
  };
}
