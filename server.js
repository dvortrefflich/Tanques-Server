// Servidor de Tanques: sirve el juego (index.html) y gestiona salas por WebSocket.
// No ejecuta la partida: el navegador del anfitrión la simula y el servidor solo reenvía mensajes.
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000, MAX_PLAYERS = 8, MAPS = ['S', 'M', 'L', 'XL'];
const page = () => fs.readFileSync(path.join(__dirname, 'index.html'));

const server = http.createServer((req, res) => {
  if (req.url === '/health') return res.end('ok');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page());
});
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

const rooms = new Map();   // id -> { id, name, map, level, bots, started, players: [{ id, name, color, ws }] }
let nextId = 1;
const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const clean = (s, n) => String(s || '').replace(/[<>]/g, '').trim().slice(0, n);
const COLOR = /^#[0-9a-f]{6}$/i;
const level = v => Math.max(0, Math.min(5, Math.round(+v))) || (+v === 0 ? 0 : 5);
const fitBots = r => { r.bots = Math.max(0, Math.min(MAX_PLAYERS - r.players.length, Math.round(+r.bots) || 0)); };   // los humanos tienen prioridad sobre los bots
const publicRoom = r => ({ id: r.id, name: r.name, map: r.map, level: r.level, bots: r.bots, mode: r.mode, nTeams: r.nTeams, teams: r.teams, started: r.started, v: r.v,
  players: r.players.map((p, i) => ({ id: p.id, name: p.name, color: p.color, host: i === 0 })) });
const lobbyList = () => [...rooms.values()].filter(r => !r.started).map(publicRoom);
const broadcastRoom = r => r.players.forEach(p => send(p.ws, { t: 'room', room: publicRoom(r) }));

function leave(ws) {
  const r = ws.room; if (!r) return;
  ws.room = null;
  const wasHost = r.players[0] && r.players[0].ws === ws;
  r.players = r.players.filter(p => p.ws !== ws);
  if (wasHost || !r.players.length) {   // si se va el anfitrión, la sala se cierra
    r.players.forEach(p => { p.ws.room = null; send(p.ws, { t: 'closed' }); });
    rooms.delete(r.id);
  } else if (r.started) send(r.players[0].ws, { t: 'left', id: ws.id });
  else broadcastRoom(r);
}

wss.on('connection', ws => {
  ws.id = nextId++; ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  send(ws, { t: 'hello', id: ws.id });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const r = ws.room, isHost = r && r.players[0].ws === ws;
    switch (m.t) {
      case 'list': return send(ws, { t: 'rooms', rooms: lobbyList() });
      case 'ping': return send(ws, { t: 'pong', c: m.c });   // para medir el ping
      case 'create': {
        leave(ws);
        const room = { id: String(nextId++), name: clean(m.name, 24) || 'Partida', map: MAPS.includes(m.map) ? m.map : 'S', v: clean(m.v, 10), level: level(m.level), bots: 0, mode: 'ffa', nTeams: 2, teams: {}, started: false, players: [] };
        rooms.set(room.id, room);
        return joinRoom(room);
      }
      case 'join': {
        const room = rooms.get(String(m.id));
        if (!room || room.started) return send(ws, { t: 'error', msg: 'Esa partida ya no está disponible.' });
        if (room.v !== clean(m.v, 10)) return send(ws, { t: 'error', msg: 'Esa partida usa otra versión del juego. Recargad la página todos.' });
        if (room.players.length >= MAX_PLAYERS) return send(ws, { t: 'error', msg: 'La partida está llena.' });
        leave(ws); return joinRoom(room);
      }
      case 'leave': return leave(ws);
      case 'settings':   // el anfitrión cambia la sala mientras va entrando gente
        if (!isHost || r.started) return;
        r.name = clean(m.name, 24) || r.name; if (MAPS.includes(m.map)) r.map = m.map;
        r.level = level(m.level); r.bots = m.bots; fitBots(r);
        r.mode = m.mode === 'teams' ? 'teams' : 'ffa'; r.nTeams = Math.max(2, Math.min(4, Math.round(+m.nTeams) || 2));
        r.teams = Object.fromEntries(Object.entries(m.teams && typeof m.teams === 'object' ? m.teams : {}).slice(0, 32)
          .filter(([k, v]) => k.length <= 8 && Number.isInteger(v) && v >= 0 && v < 4));   // plaza -> equipo
        return broadcastRoom(r);
      case 'start':
        if (!isHost || r.players.length + r.bots < 2) return;
        r.started = true;
        return r.players.forEach(p => send(p.ws, { t: 'start', room: publicRoom(r) }));
      case 'lobby':   // el anfitrión vuelve con todos a la pantalla de ajustes
        if (!isHost || !r.started) return;
        r.started = false;
        return r.players.forEach(p => send(p.ws, { t: 'lobby', room: publicRoom(r) }));
      case 'rematch':   // el anfitrión vuelve a empezar con los mismos jugadores
        if (!isHost || !r.started) return;
        return r.players.forEach(p => send(p.ws, { t: 'start', room: publicRoom(r) }));
      case 'input':   // jugador -> anfitrión
        if (r && r.started && !isHost) send(r.players[0].ws, { t: 'input', id: ws.id, i: m.i });
        return;
      case 'state':   // anfitrión -> resto de jugadores
        if (isHost) { const msg = JSON.stringify({ t: 'state', s: m.s }); r.players.slice(1).forEach(p => p.ws.readyState === 1 && p.ws.send(msg)); }
        return;
    }
    function joinRoom(room) {
      ws.room = room;
      room.players.push({ id: ws.id, ws, name: clean(m.me && m.me.name, 14) || 'Jugador', color: COLOR.test(m.me && m.me.color) ? m.me.color : '#2f7de1' });
      fitBots(room);
      broadcastRoom(room);
    }
  });
  ws.on('close', () => leave(ws));
});

setInterval(() => wss.clients.forEach(ws => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); }), 30000);
server.listen(PORT, () => console.log(`Tanques escuchando en el puerto ${PORT}`));
