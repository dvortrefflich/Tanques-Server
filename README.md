# Tanques 3D

Juego de tanques 3D en el navegador: un jugador contra IA o multijugador online.

## Archivos
- `index.html`: el juego entero (Three.js desde cdnjs).
- `server.js`: servidor Node.js. Sirve `index.html` y gestiona las salas por WebSocket.
  No simula la partida: el navegador del anfitrión la ejecuta y el servidor reenvía teclas y estado.
- `package.json`: dependencias (solo `ws`).

## Probar en tu ordenador
```
npm install
npm start
```
Abre http://localhost:3000 en dos pestañas.

## Publicar gratis en Render
1. Crea un repositorio en GitHub y sube estos 3 archivos (`index.html`, `server.js`, `package.json`).
2. En https://render.com entra con tu cuenta de GitHub → **New** → **Web Service** → elige el repositorio.
3. Configuración: Language **Node**, Build Command `npm install`, Start Command `npm start`, Instance Type **Free**.
4. Pulsa **Deploy**. Te dará una URL tipo `https://tanques-xxxx.onrender.com`: ese es el enlace para jugar.

El plan gratis se duerme tras 15 minutos sin uso; la primera conexión puede tardar ~1 minuto.

## Jugar abriendo solo el HTML
En `index.html`, pon la URL del servidor en `SERVER_URL`, por ejemplo:
`const SERVER_URL = 'wss://tanques-xxxx.onrender.com';`
Así el archivo funciona online aunque lo abras desde tu ordenador.
