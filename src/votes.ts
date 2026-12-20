import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { ancestors, firstSheet, type DocumentData } from '../dist/shared/contract.js';
type Round = {
  id: string;
  page: string;
  limit: number;
  options: { id: string; label: string }[];
  votes: Map<string, Set<string>>;
  ended: boolean;
};
type Group = { participants: Map<WebSocket, string>; round?: Round };
export function voting(read: (room: string) => DocumentData | undefined) {
  const rooms = new Map<string, Group>();
  function publish(group: Group, only?: WebSocket) {
    const round = group.round;
    const totals = new Map<string, number>();
    if (round?.ended)
      for (const picks of round.votes.values())
        for (const id of picks) totals.set(id, (totals.get(id) ?? 0) + 1);
    for (const [client, person] of group.participants) {
      if ((only && client !== only) || client.readyState !== WebSocket.OPEN) continue;
      const ballot = round
        ? {
            id: round.id,
            page: round.page,
            limit: round.limit,
            ended: round.ended,
            options: round.options.map((item) => ({
              ...item,
              count: round.ended ? (totals.get(item.id) ?? 0) : undefined,
            })),
            mine: [...(round.votes.get(person) ?? [])],
          }
        : null;
      client.send(JSON.stringify({ ballot }));
    }
  }
  return {
    join(room: string, ws: WebSocket, person: string) {
      if (!/^[a-f0-9-]{36}$/.test(person)) return;
      let group = rooms.get(room);
      if (!group) {
        group = { participants: new Map() };
        rooms.set(room, group);
      }
      if (group.participants.has(ws)) return;
      group.participants.set(ws, person);
      publish(group, ws);
    },
    leave(room: string, ws: WebSocket) {
      const group = rooms.get(room);
      if (group) {
        group.participants.delete(ws);
        if (!group.participants.size) rooms.delete(room);
      }
    },
    act(
      room: string,
      ws: WebSocket,
      request: { action: string; page: string; limit: number; id: string; item: string },
    ) {
      const group = rooms.get(room),
        person = group?.participants.get(ws);
      if (!group || !person) return;
      const round = group.round;
      if (request.action === 'start' && !round) {
        if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 20) return;
        const data = read(room);
        if (!data) return;
        const ids = new Map(data.shapes.map((s) => [s.id, s]));
        const options = data.shapes
          .filter(
            (s) =>
              s.kind === 'note' &&
              !s.hidden &&
              (s.page ?? firstSheet.id) === request.page &&
              !ancestors(s, ids).some((f) => f.hidden),
          )
          .map((s, i) => ({ id: s.id, label: s.text.slice(0, 160) || 'Note ' + (i + 1) }));
        if (options.length < 2 || options.length > 200) {
          ws.send(JSON.stringify({ ballotError: 'Use a page with 2–200 visible notes.' }));
          return;
        }
        group.round = {
          id: randomUUID(),
          page: request.page,
          limit: Math.min(request.limit, options.length),
          options,
          votes: new Map(),
          ended: false,
        };
      } else if (round && round.id === request.id) {
        if (request.action === 'choose' && !round.ended && round.options.some((s) => s.id === request.item)) {
          const picks = round.votes.get(person) ?? new Set<string>();
          if (!picks.delete(request.item) && picks.size < round.limit) picks.add(request.item);
          round.votes.set(person, picks);
          publish(group, ws);
          return;
        } else if (request.action === 'finish') round.ended = true;
        else if (request.action === 'clear' && round.ended) group.round = undefined;
        else return;
      } else return;
      publish(group);
    },
  };
}
