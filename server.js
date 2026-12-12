// Servidor de Tanques: sirve el juego (index.html), gestiona salas por WebSocket y CORRE LA PARTIDA.
// La lógica del juego (mapas, tanques, balas, bots) se lee del propio index.html, entre SHARED START y SHARED END:
// así el navegador y el servidor usan exactamente el mismo código. Cada sala la corre en su propio "mundo" (vm).
const http = require('http'), fs = require('fs'), path = require('path'), vm = require('vm');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000, MAX_PLAYERS = 8, MAPS = ['S', 'M', 'L', 'XL'];
const page = () => fs.readFileSync(path.join(__dirname, 'index.html'));
const html = page().toString('utf8');
const shared = html.slice(html.indexOf('// ===== SHARED START'), html.indexOf('// ===== SHARED END'));
const GAME = new vm.Script(`'use strict';\n${shared}\n;({ CFG, MAP, loadMap, State, Sim, Bot, lineup, emptyIntent, pack, hitsWall, inArena })`, { filename: 'shared.js' });
const STEP = 1 / 60;

const server = http.createServer((req, res) => {
  if (req.url === '/health') return res.end('ok');
  const asset = { '/musica.mp3': 'audio/mpeg', '/batalla.mp3': 'audio/mpeg', '/sfx.wav': 'audio/wav' }[req.url.split('?')[0]];
  if (asset) {   // música y efectos del juego (archivos junto a server.js)
    const f = path.join(__dirname, req.url.split('?')[0].slice(1));
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': asset, 'Cache-Control': 'public, max-age=86400', 'Access-Control-Allow-Origin': '*' });
    return fs.createReadStream(f).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page());
});
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

const rooms = new Map();   // id -> { id, name, map, level, bots, started, players: [{ id, name, color, ws }] }
let nextId = 1;
const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const clean = (s, n) => String(s || '').replace(/[<>]/g, '').trim().slice(0, n);
const COLOR = /^#[0-9a-f]{6}$/i;
const level = v => Number.isFinite(+v) && v !== null && v !== '' ? Math.max(0, Math.min(5, Math.round(+v * 20) / 20)) : 5;
const fitBots = r => { r.bots = Math.max(0, Math.min(MAX_PLAYERS - r.players.length, Math.round(+r.bots) || 0)); };   // los humanos tienen prioridad sobre los bots
const publicRoom = r => ({ round: r.round, id: r.id, name: r.name, map: r.map, level: r.level, bots: r.bots, mode: r.mode, nTeams: r.nTeams, teams: r.teams, ff: !!r.ff, gap: r.gap ?? 10, seed: r.seed || 0, lay: r.lay || null, started: r.started, v: r.v,
  players: r.players.map((p, i) => ({ id: p.id, name: p.name, color: p.color, host: i === 0 })) });
const lobbyList = () => [...rooms.values()].filter(r => !r.started).map(publicRoom);
const broadcastRoom = r => r.players.forEach(p => send(p.ws, { t: 'room', room: publicRoom(r) }));

function leave(ws) {
  const r = ws.room; if (!r) return;
  ws.room = null;
  const wasHost = r.players[0] && r.players[0].ws === ws;
  r.players = r.players.filter(p => p.ws !== ws);
  if (wasHost || !r.players.length) {   // si se va el anfitrión, la sala se cierra
    stopGame(r);
    r.players.forEach(p => { p.ws.room = null; send(p.ws, { t: 'closed' }); });
    rooms.delete(r.id);
  } else if (r.started) { if (r.game) delete r.game.remote[ws.id]; }   // su tanque se queda quieto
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
        const room = { round: 0, wins: {}, id: String(nextId++), name: clean(m.name, 24) || 'Partida', map: MAPS.includes(m.map) ? m.map : 'S', v: clean(m.v, 10), level: level(m.level), bots: 0, mode: 'ffa', nTeams: 2, teams: {}, ff: false, gap: 10, started: false, players: [] };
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
        r.mode = m.mode === 'teams' ? 'teams' : 'ffa'; r.ff = !!m.ff; r.gap = Math.max(0, Math.min(100, Math.round(+m.gap) || 0)); r.seed = Math.abs(Math.round(+m.seed) || 0) % 100000;
        { const L = m.lay && typeof m.lay === 'object' ? m.lay : null, num = n => Number.isFinite(+n), KINDS = ['stone', 'crate', 'barrel'];   // colocación hecha a mano
          r.lay = L ? { walls: Array.isArray(L.walls) ? L.walls.slice(0, 150).filter(w => Array.isArray(w) && w.slice(0, 4).every(num)).map(w => [+w[0], +w[1], +w[2], +w[3], KINDS.includes(w[4]) ? w[4] : 'stone']) : null,
            spawns: Array.isArray(L.spawns) ? L.spawns.slice(0, 8).map(p => Array.isArray(p) && num(p[0]) && num(p[1]) ? [+p[0], +p[1]] : null) : null } : null; } r.nTeams = Math.max(2, Math.min(4, Math.round(+m.nTeams) || 2));
        r.teams = Object.fromEntries(Object.entries(m.teams && typeof m.teams === 'object' ? m.teams : {}).slice(0, 32)
          .filter(([k, v]) => k.length <= 8 && Number.isInteger(v) && v >= 0 && v < 4));   // plaza -> equipo
        return broadcastRoom(r);
      case 'move': {   // cualquiera de la sala puede arrastrar un obstáculo o un tanque (sin añadir, quitar ni tocar ajustes)
        if (!r || r.started) return;
        const i = Math.round(+m.i), x = +m.x, y = +m.y; if (!(i >= 0 && i < 200) || !Number.isFinite(x) || !Number.isFinite(y)) return;
        const room = publicRoom(r), G = GAME.runInNewContext({}), roster = G.lineup(room.players, r.bots || 0, room);
        G.loadMap(r.map, r.level, roster, r.seed || 0, r.lay);   // colocación actual tal y como la ven todos
        const walls = G.MAP.walls.map(w => w.slice(0, 5)), spots = G.MAP.spots.map(p => [p.x, p.y]);
        if (m.what === 'wall' && i < walls.length) { walls[i][0] = x; walls[i][1] = y; r.lay = { walls, spawns: r.lay && r.lay.spawns || null }; }
        else if (m.what === 'tank' && i < spots.length) { spots[i] = [x, y]; r.lay = { walls: r.lay && r.lay.walls || null, spawns: spots }; }
        else return;
        return broadcastRoom(r);
      }
      case 'start':
        if (!isHost || r.players.length + r.bots < 2) return;
        r.started = true;
        return startGame(r);
      case 'lobby':   // el anfitrión vuelve con todos a la pantalla de ajustes
        if (!isHost || !r.started) return;
        r.started = false; stopGame(r);
        return r.players.forEach(p => send(p.ws, { t: 'lobby', room: publicRoom(r) }));
      case 'rematch':   // el anfitrión vuelve a empezar con los mismos jugadores
        if (!isHost || !r.started) return;
        return startGame(r);
      case 'input':   // jugador -> servidor: su posición (la predice su navegador) y sus disparos
        if (r && r.game && m.i && typeof m.i === 'object') onInput(r.game, ws.id, m.i);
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

// ===== PARTIDA EN EL SERVIDOR =====
// Cada sala tiene su mundo (vm) con su mapa, su estado y sus bots. 60 pasos por segundo; manda la foto 30 veces por segundo.
function startGame(r) {
  stopGame(r);
  r.round++;
  const room = publicRoom(r), G = GAME.runInNewContext({});
  const roster = G.lineup(room.players, r.bots || 0, room);
  G.loadMap(r.map, r.level, roster, r.seed || 0, r.lay);
  const state = G.State.create(roster.length - 1, 'countdown', roster, r.wins);
  state.ff = r.mode === 'teams' && !!r.ff;   // fuego amigo
  const byWs = {}; roster.forEach((p, i) => { if (!p.bot) byWs[p.id] = i; });
  const game = r.game = { G, state, roster, byWs, remote: {}, tick: 0, acc: 0, last: process.hrtime.bigint(),
    controllers: roster.map((p, i) => p.bot ? G.Bot() : remoteIntent(i)) };
  function remoteIntent(i) {   // disparo pendiente de un jugador: se guarda (hasta 0,4 s) hasta que su tanque pueda disparar
    return () => {
      const q = game.remote[roster[i].id], t = game.state.tanks[i];
      if (!q) return G.emptyIntent();
      if (game.state.t - q.at > 0.4) q.fire = q.lob = false;
      const I = { ...G.emptyIntent(), fire: !!q.fire, lob: !!q.lob };
      if (!t.cd && !t.stun && !t.windup) q.fire = q.lob = false;
      return I;
    };
  }
  r.players.forEach(p => send(p.ws, { t: 'start', room: publicRoom(r) }));
  game.timer = setInterval(() => tickGame(r), 8);
}
function stopGame(r) { if (r.game) { clearInterval(r.game.timer); r.game = null; } }
function tickGame(r) {
  const g = r.game, now = process.hrtime.bigint();
  g.acc += Math.min(0.25, Number(now - g.last) / 1e9); g.last = now;
  let send30 = false;
  while (g.acc >= STEP) {
    g.acc -= STEP; g.tick++;
    const intents = {};
    g.controllers.forEach((c, id) => { intents[id] = c(g.state, id); });
    g.G.Sim.step(g.state, intents, STEP);
    if (g.tick % 2 === 0) send30 = true;
  }
  if (!send30) return;
  r.wins = g.state.wins;
  const msg = JSON.stringify({ t: 'state', s: g.G.pack(g.state, r.round) }, (k, v) => typeof v === 'number' ? Math.round(v * 100) / 100 : v);
  r.players.forEach(p => p.ws.readyState === 1 && p.ws.send(msg));
}
function onInput(g, wsId, i) {
  const idx = g.byWs[wsId], t = g.state.tanks[idx], { G } = g;
  if (idx == null || !t) return;
  if (i.fire || i.lob) g.remote[wsId] = { fire: !!i.fire, lob: !!i.lob, at: g.state.t };
  const p = i.p, r = G.CFG.tank.r - 2;   // el servidor acepta la posición que manda cada jugador si es válida
  if (p && !t.dead && g.state.phase === 'play' && ['x', 'y', 'aim', 'hull'].every(k => Number.isFinite(p[k])) && !G.hitsWall(p.x, p.y, r) && G.inArena(p.x, p.y, r))
    Object.assign(t, { x: p.x, y: p.y, aim: p.aim, hull: p.hull });
}

setInterval(() => wss.clients.forEach(ws => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); }), 30000);
server.listen(PORT, () => console.log(`Tanques escuchando en el puerto ${PORT}`));
