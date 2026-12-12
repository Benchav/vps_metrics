import { useEffect, useState, useRef } from 'react';
import { toast } from 'sonner';
import type { SystemMetrics } from '@vps-metrics/shared';
import { socket } from '../lib/socket';

// 12 points x 5 s = 60 s, matching the chart labels.
const MAX_HISTORY = 12;

export function useMetrics() {
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [history, setHistory] = useState<SystemMetrics[]>([]);
  const [connected, setConnected] = useState(false);
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const lastAlertTime = useRef<number>(Date.now());

  useEffect(() => {
    setConnected(socket.connected);

    const onConnect = () => {
      setConnected(true);
    };

    const onConnectError = () => {
      setConnected(false);
    };

    const onDisconnect = () => {
      setConnected(false);
    };

    const onMetricsHistory = (data: SystemMetrics[]) => {
      const recent = data.slice(-MAX_HISTORY);
      setHistory(recent);
      if (recent.length > 0) {
        setMetrics(recent[recent.length - 1]);
        const latest = recent[recent.length - 1];
        if (latest.alerts.length > 0) {
          lastAlertTime.current = Math.max(...latest.alerts.map(a => new Date(a.timestamp).getTime()));
        }
      }
    };

    const onMetrics = (data: SystemMetrics) => {
      setMetrics(data);

      setServerVersion(prev => {
        if (prev && prev !== data.serverVersion) {
          setUpdateAvailable(true);
        }
        return prev || data.serverVersion;
      });

      if (data.alerts && data.alerts.length > 0) {
        data.alerts.forEach(alert => {
          const alertTime = new Date(alert.timestamp).getTime();
          if (alertTime > lastAlertTime.current) {
            lastAlertTime.current = alertTime;
            if (alert.level === 'danger') {
              toast.error(alert.message);
            } else {
              toast.warning(alert.message);
            }
          }
        });
      }

      setHistory((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.timestamp === data.timestamp) return prev;

        const newHistory = [...prev, data];
        // Retain only the last 60 seconds of data points
        if (newHistory.length > MAX_HISTORY) {
          newHistory.splice(0, newHistory.length - MAX_HISTORY);
        }
        return newHistory;
      });
    };

    socket.on('connect', onConnect);
    socket.on('connect_error', onConnectError);
    socket.on('disconnect', onDisconnect);
    socket.on('metrics_history', onMetricsHistory);
    socket.on('metrics', onMetrics);

    return () => {
      socket.off('connect', onConnect);
      socket.off('connect_error', onConnectError);
      socket.off('disconnect', onDisconnect);
      socket.off('metrics_history', onMetricsHistory);
      socket.off('metrics', onMetrics);
    };
  }, []);

  return { metrics, history, connected, updateAvailable, serverVersion };
}
