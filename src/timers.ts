import { WebSocket } from 'ws';
type State = { remaining: number; running: boolean; since: number };
export function timers() {
  const rooms = new Map<string, { players: Set<WebSocket>; state?: State }>();
  function remaining(state: State) {
    return Math.max(0, state.remaining - (state.running ? performance.now() - state.since : 0));
  }
  function send(ws: WebSocket, state?: State) {
    if (ws.readyState === WebSocket.OPEN)
      ws.send(
        JSON.stringify({
          timer: state ? { running: state.running, remaining: Math.ceil(remaining(state)) } : null,
        }),
      );
  }
  return {
    join(room: string, ws: WebSocket) {
      let value = rooms.get(room);
      if (!value) {
        value = { players: new Set() };
        rooms.set(room, value);
      }
      value.players.add(ws);
      send(ws, value.state);
    },
    leave(room: string, ws: WebSocket) {
      const entry = rooms.get(room);
      if (!entry) return;
      entry.players.delete(ws);
      if (!entry.players.size) rooms.delete(room);
    },
    command(room: string, ws: WebSocket, op: unknown) {
      const entry = rooms.get(room);
      if (!entry?.players.has(ws)) return false;
      const s = entry.state,
        now = performance.now();
      if (typeof op === 'number' && Number.isInteger(op) && op >= 1 && op <= 7200) {
        if (!s) entry.state = { remaining: op * 1000, running: true, since: now };
      } else if (op === 'stop') entry.state = undefined;
      else if ((op === 'pause' || op === 'resume' || op === 'extend') && s) {
        const ms = remaining(s);
        entry.state = {
          remaining: op === 'extend' ? Math.min(ms + 60000, 7200000) : ms,
          running: op === 'resume' || (op === 'extend' && (s.running || !ms)),
          since: now,
        };
      } else return false;
      for (const client of entry.players) send(client, entry.state);
      return true;
    },
  };
}
