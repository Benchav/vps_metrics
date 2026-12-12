// Load .env file FIRST — before any other module reads process.env
import 'dotenv/config';

import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import path from 'path';
import { getMetricsHistory, startMonitoring, stopMonitoring } from './monitor';
import { registerProjectsSocket, stopProjectsMonitoring } from './projects';

const app = express();
app.use(cors());

// --- API Routes (must be declared BEFORE static middleware and SPA fallback) ---
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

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
  console.log('🔓 Running in open mode (direct access).');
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
