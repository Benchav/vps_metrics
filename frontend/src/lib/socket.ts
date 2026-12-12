import { io, Socket } from 'socket.io-client';

const SOCKET_URL = import.meta.env.PROD
  ? '/'
  : 'http://localhost:3012';

/**
 * Single Socket.IO connection shared by all dashboard hooks.
 * Hooks must remove only their own named listeners on cleanup; never call
 * removeAllListeners() or disconnect() here, or they would break the others.
 */
export const socket: Socket = io(SOCKET_URL, {
  transports: ['websocket'],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  timeout: 10000,
});
