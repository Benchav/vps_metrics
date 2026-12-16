import { Server } from 'socket.io';
import type { SystemMetrics } from '@vps-metrics/shared';
import { getHardwareMetrics, primeHardwareSampler } from './services/hardware.service';
import { AlertEngine } from './services/alert.engine';
import { notifyAlerts } from './services/notifier';

const INTERVAL_MS = 5000;
const SERVER_VERSION = Date.now().toString();
const MAX_HISTORY = 12; // 12 points x 5 s = 60 s of chart history

// State managers
const alertEngine = new AlertEngine(100);
const metricsHistory: SystemMetrics[] = [];

let timer: NodeJS.Timeout | null = null;
let starting = false;
let collecting = false;

export function getMetricsHistory() {
  return metricsHistory;
}

async function collectMetrics(io: Server) {
  if (collecting) return;
  collecting = true;

  try {
    const rawMetrics = await getHardwareMetrics();
    const newAlerts = alertEngine.evaluate(rawMetrics);
    notifyAlerts(newAlerts);

    const metrics: SystemMetrics = {
      serverVersion: SERVER_VERSION,
      timestamp: new Date().toISOString(),
      ...rawMetrics,
      alerts: alertEngine.getHistory(),
    };

    // Update history buffer
    metricsHistory.push(metrics);
    if (metricsHistory.length > MAX_HISTORY) {
      metricsHistory.shift();
    }

    // Emit only if there is still at least one connected client
    if (io.engine.clientsCount > 0) {
      io.emit('metrics', metrics);
    }
  } catch (err) {
    console.error('Error fetching metrics:', err);
  } finally {
    collecting = false;
  }
}

export async function startMonitoring(io: Server) {
  if (timer || starting) return;
  starting = true;

  try {
    console.log(`[Monitor] Starting hardware sampling every ${INTERVAL_MS} ms...`);
    await primeHardwareSampler();

    // A client may have connected and disconnected while priming.
    if (io.engine.clientsCount === 0) {
      console.log('[Monitor] No clients connected after sampler prime; not starting.');
      return;
    }

    timer = setInterval(() => {
      void collectMetrics(io);
    }, INTERVAL_MS);
  } catch (err) {
    console.error('[Monitor] Failed to start hardware sampling:', err);
  } finally {
    starting = false;
  }
}

export function stopMonitoring() {
  if (!timer) return;

  clearInterval(timer);
  timer = null;
  console.log('[Monitor] Stopped hardware sampling (no connected clients).');
}
