import type { Server, Socket } from 'socket.io';
import type { ProjectsSnapshot, ProjectsStorageSnapshot } from '@vps-metrics/shared';
import {
  describeDockerHost,
  getProjectsConfig,
  getProjectsSnapshot,
  getProjectsStorageSnapshot,
  isProjectsEnabled,
} from './services/docker.service';

const subscribers = new Set<string>();

let timer: NodeJS.Timeout | null = null;
let currentSnapshot: ProjectsSnapshot | null = null;
let currentStorageSnapshot: ProjectsStorageSnapshot | null = null;
let storageRefreshing = false;
let loggedEnabled = false;
let lastManualRefreshAt = 0;

function logEnabledOnce(): void {
  if (loggedEnabled || !isProjectsEnabled()) return;
  loggedEnabled = true;
  const config = getProjectsConfig();
  console.log(
    `[Projects] Docker metrics enabled (mode ${config.enabledSetting}, ${describeDockerHost()}, refresh ${config.refreshMs} ms, max ${config.maxContainers} containers).`,
  );
}

async function pushSnapshot(io: Server, target?: Socket, force = false, forceList = false): Promise<void> {
  try {
    const snapshot = await getProjectsSnapshot(force, forceList);
    currentSnapshot = snapshot;

    if (target) {
      target.emit('projects', snapshot);
    } else {
      io.to('projects').emit('projects', snapshot);
    }
  } catch (error) {
    console.error('[Projects] Failed to build snapshot:', error);
  }
}

function ensureTimer(io: Server): void {
  if (timer || !isProjectsEnabled() || subscribers.size === 0) return;

  const { refreshMs } = getProjectsConfig();
  timer = setInterval(() => {
    if (subscribers.size === 0) {
      stopTimer();
      return;
    }
    void pushSnapshot(io, undefined, true, false);
  }, refreshMs);

  console.log(`[Projects] Sampling started (${subscribers.size} subscriber(s), every ${refreshMs} ms).`);
}

function stopTimer(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  console.log('[Projects] Sampling stopped (no subscribers).');
}

export function subscribeProjects(io: Server, socket: Socket): void {
  if (subscribers.has(socket.id)) return;
  subscribers.add(socket.id);
  socket.join('projects');
  logEnabledOnce();

  if (currentSnapshot) {
    socket.emit('projects', currentSnapshot);
  }
  if (currentStorageSnapshot) {
    socket.emit('projects_storage', currentStorageSnapshot);
  }
  if (storageRefreshing) {
    socket.emit('projects_storage_status', { measuring: true });
  }

  void pushSnapshot(io, socket);
  ensureTimer(io);
}

function getCachedStorage(socket: Socket): void {
  // Cached read only: this never touches Docker and is safe even if the
  // subscribe packet and this packet race each other.
  if (currentStorageSnapshot) {
    socket.emit('projects_storage', currentStorageSnapshot);
  }
  if (storageRefreshing) {
    socket.emit('projects_storage_status', { measuring: true });
  }
}

async function refreshStorage(io: Server, socket: Socket): Promise<void> {
  if (!subscribers.has(socket.id) || storageRefreshing) return;

  storageRefreshing = true;
  io.to('projects').emit('projects_storage_status', { measuring: true });

  try {
    const snapshot = await getProjectsStorageSnapshot();
    currentStorageSnapshot = snapshot;
    io.to('projects').emit('projects_storage', snapshot);
  } catch (error) {
    console.error('[Projects] Failed to measure storage:', error);
  } finally {
    storageRefreshing = false;
    io.to('projects').emit('projects_storage_status', { measuring: false });
  }
}

export function unsubscribeProjects(socket: Socket): void {
  if (!subscribers.delete(socket.id)) return;
  socket.leave('projects');
  if (subscribers.size === 0) stopTimer();
}

export function removeProjectsSubscriber(socket: Socket): void {
  unsubscribeProjects(socket);
}

export function refreshProjects(io: Server, socket: Socket): void {
  if (!subscribers.has(socket.id)) return;

  // Throttle manual refreshes; the UI also disables the button while loading,
  // but this protects the Docker API from a misbehaving client.
  const now = Date.now();
  if (now - lastManualRefreshAt < 2000) return;
  lastManualRefreshAt = now;

  // Manual refresh also refreshes the container list so newly started
  // containers appear immediately.
  void pushSnapshot(io, undefined, true, true);
}

export function registerProjectsSocket(io: Server, socket: Socket): void {
  socket.on('projects_subscribe', () => subscribeProjects(io, socket));
  socket.on('projects_unsubscribe', () => unsubscribeProjects(socket));
  socket.on('projects_refresh', () => refreshProjects(io, socket));
  socket.on('projects_storage_get', () => getCachedStorage(socket));
  socket.on('projects_storage_refresh', () => {
    void refreshStorage(io, socket);
  });
  socket.on('disconnect', () => removeProjectsSubscriber(socket));
}

export function stopProjectsMonitoring(): void {
  stopTimer();
  subscribers.clear();
}
