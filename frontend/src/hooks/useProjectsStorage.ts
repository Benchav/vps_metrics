import { useCallback, useEffect, useState } from 'react';
import type { ProjectsStorageSnapshot } from '@vps-metrics/shared';
import { socket } from '../lib/socket';

interface StorageStatus {
  measuring: boolean;
}

export function useProjectsStorage() {
  const [snapshot, setSnapshot] = useState<ProjectsStorageSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [connected, setConnected] = useState(socket.connected);

  useEffect(() => {
    const onStorage = (data: ProjectsStorageSnapshot) => {
      setSnapshot(data);
      setLoading(false);
    };

    const onStatus = (data: StorageStatus) => {
      setLoading(Boolean(data?.measuring));
    };

    const onConnect = () => {
      setConnected(true);
      // Only ask for the in-memory cached result. This never triggers Docker.
      socket.emit('projects_storage_get');
    };

    const onDisconnect = () => {
      setConnected(false);
      setLoading(false);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible' || !socket.connected) return;
      // Pick up a measurement performed by another tab while this one was
      // hidden. This is a cached read, never a Docker measurement.
      socket.emit('projects_storage_get');
    };

    socket.on('projects_storage', onStorage);
    socket.on('projects_storage_status', onStatus);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    document.addEventListener('visibilitychange', onVisibilityChange);

    setConnected(socket.connected);
    if (socket.connected) socket.emit('projects_storage_get');

    return () => {
      socket.off('projects_storage', onStorage);
      socket.off('projects_storage_status', onStatus);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const measure = useCallback(() => {
    if (!socket.connected || loading) return;
    setLoading(true);
    socket.emit('projects_storage_refresh');
  }, [loading]);

  return { snapshot, loading, connected, measure };
}
