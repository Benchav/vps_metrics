// Load .env file FIRST — before any other module reads process.env
import 'dotenv/config';

import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import path from 'path';
import crypto from 'crypto';
import { getMetricsHistory, startMonitoring, stopMonitoring } from './monitor';
import { registerProjectsSocket, stopProjectsMonitoring } from './projects';

const app = express();
app.use(cors());

// --- API Routes (must be declared BEFORE static middleware and SPA fallback) ---
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

// --- Optional password protection (enabled when AUTH_PASSWORD is set) ---
const AUTH_USER = process.env.AUTH_USER || 'admin';
const AUTH_PASSWORD = process.env.AUTH_PASSWORD || '';
const AUTH_ENABLED = AUTH_PASSWORD.length > 0;
const SESSION_COOKIE = 'vm_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_SECRET = crypto.createHash('sha256').update('vpsmetrics-session:' + AUTH_PASSWORD).digest();

function signSession(username: string): string {
  const payload = `${username}|${Date.now() + SESSION_TTL_MS}`;
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

function isAuthed(cookieHeader: string | undefined): boolean {
  if (!AUTH_ENABLED) return true;
  const token = parseCookies(cookieHeader)[SESSION_COOKIE];
  if (!token) return false;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return false;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  const payload = Buffer.from(encoded, 'base64url').toString('utf8');
  const [username, exp] = payload.split('|');
  return username === AUTH_USER && Number(exp) > Date.now();
}

function loginPageHtml(error: boolean): string {
  const err = error ? '<div class="err">Usuario o contraseña incorrectos.</div>' : '';
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>JoshBen-Monitoring · Acceso</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(900px 500px at 15% -10%,#1a2748,transparent 60%),#070b14;color:#e8eefb;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:20px}
.card{width:min(380px,100%);background:rgba(16,24,42,.88);border:1px solid rgba(120,150,200,.18);border-radius:18px;padding:28px;box-shadow:0 20px 60px rgba(0,0,0,.45)}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:15px;margin-bottom:18px}
.dot{width:9px;height:9px;border-radius:50%;background:#3b82f6;box-shadow:0 0 10px #3b82f6}
h1{font-size:20px;margin:0 0 4px}
p{color:#8fa1bd;font-size:13px;margin:0 0 16px}
label{display:block;font-size:12px;color:#9fb0c8;margin:12px 0 6px}
input{width:100%;padding:11px 12px;border-radius:10px;border:1px solid rgba(120,150,200,.25);background:#0b1322;color:#e8eefb;font-size:15px;outline:none}
input:focus{border-color:#3b82f6}
button{width:100%;margin-top:20px;padding:12px;border:0;border-radius:10px;background:#3b82f6;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
button:hover{background:#2f6fd8}
.err{background:rgba(248,113,113,.12);border:1px solid rgba(248,113,113,.35);color:#fca5a5;font-size:13px;padding:9px 12px;border-radius:9px;margin-bottom:4px}
</style></head>
<body><form class="card" method="post" action="/api/login">
<div class="brand"><span class="dot"></span>JoshBen-Monitoring</div>
<h1>Acceso restringido</h1>
<p>Introduce tus credenciales para ver el panel.</p>
${err}
<label for="u">Usuario</label><input id="u" name="username" value="${AUTH_USER.replace(/"/g, '&quot;')}" autocomplete="username" required>
<label for="p">Contraseña</label><input id="p" name="password" type="password" autocomplete="current-password" required autofocus>
<button type="submit">Entrar</button>
</form></body></html>`;
}

if (AUTH_ENABLED) {
  app.get('/login', (req, res) => {
    res.type('html').send(loginPageHtml(req.query.error === '1'));
  });

  app.post('/api/login', express.urlencoded({ extended: false }), (req, res) => {
    const username = String((req.body && req.body.username) || '');
    const password = String((req.body && req.body.password) || '');
    const userOk = username === AUTH_USER;
    let passOk = false;
    if (password.length === AUTH_PASSWORD.length) {
      passOk = crypto.timingSafeEqual(Buffer.from(password), Buffer.from(AUTH_PASSWORD));
    }
    if (!userOk || !passOk) {
      res.redirect(302, '/login?error=1');
      return;
    }
    const cookie = `${SESSION_COOKIE}=${signSession(username)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
    res.setHeader('Set-Cookie', cookie);
    res.redirect(302, '/');
  });

  app.get('/logout', (_req, res) => {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    res.redirect(302, '/login');
  });

  app.use((req, res, next) => {
    if (isAuthed(req.headers.cookie)) {
      next();
      return;
    }
    if (req.path.startsWith('/socket.io')) {
      res.status(401).end();
      return;
    }
    if (req.method === 'GET' && (req.headers.accept || '').includes('text/html')) {
      res.redirect(302, '/login');
      return;
    }
    res.status(401).json({ error: 'unauthorized' });
  });
}

// Serve static frontend assets in production
const frontendDistPath = path.join(__dirname, '../../frontend/dist');
app.use(express.static(frontendDistPath));

const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  // Force native WebSockets: avoids the HTTP long-polling fallback and keeps
  // the connection alive under Cloudflare/Coolify proxy idle timeouts.
  transports: ['websocket'],
  pingInterval: 20000,
  pingTimeout: 10000
});

const PORT = process.env.PORT || 3012;

if (AUTH_ENABLED) {
  io.use((socket, next) => {
    if (isAuthed(socket.handshake.headers.cookie)) {
      next();
      return;
    }
    next(new Error('unauthorized'));
  });
}

// SPA fallback: must be LAST — only hits if no static file or API route matched
app.get('*', (req, res) => {
  res.sendFile(path.join(frontendDistPath, 'index.html'));
});

const stopIfLastClient = () => {
  if (io.engine.clientsCount === 0) {
    stopMonitoring();
  }
};

io.on('connection', (socket) => {
  console.log(`[Socket] Client connected: ${socket.id}`);

  // Emit history instantly for fast load
  socket.emit('metrics_history', getMetricsHistory());

  // The collector is global and idempotent; multiple tabs do not create
  // multiple intervals.
  void startMonitoring(io);

  // Docker projects are collected only while a client has the Projects tab
  // open. No subscribers means no Docker API calls.
  registerProjectsSocket(io, socket);

  socket.on('disconnect', () => {
    console.log(`[Socket] Client disconnected: ${socket.id}`);

    // The namespace socket is removed before this event, but Engine.IO
    // decrements clientsCount when the transport closes (next tick).
    if (io.of('/').sockets.size === 0) {
      setImmediate(stopIfLastClient);
    }
  });

  // Fallback: when the underlying WebSocket/transport closes, clientsCount
  // has already been decremented, so this is the authoritative check.
  socket.conn.once('close', stopIfLastClient);
});

const httpServer = server.listen(PORT, () => {
  console.log(`🚀 Backend server running on port ${PORT}`);
  console.log(AUTH_ENABLED
    ? '🔒 Password protection enabled (login required).'
    : '🔓 Running in open mode (direct access).');
});

// Graceful Shutdown Handler
const shutdown = () => {
  console.log('\n[System] SIGTERM/SIGINT received. Shutting down gracefully...');
  stopMonitoring();
  stopProjectsMonitoring();

  io.close(() => {
    console.log('[System] Socket.IO server closed.');
  });

  httpServer.close(() => {
    console.log('[System] HTTP server closed.');
    process.exit(0);
  });

  // Force kill if graceful shutdown takes too long (10s)
  setTimeout(() => {
    console.error('[System] Could not close connections in time, forcefully shutting down');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
