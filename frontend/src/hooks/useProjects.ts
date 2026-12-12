import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectsSnapshot } from '@vps-metrics/shared';
import { socket } from '../lib/socket';

export function useProjects() {
  const [snapshot, setSnapshot] = useState<ProjectsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(socket.connected);
  const subscribedRef = useRef(false);

  const subscribe = useCallback(() => {
    if (subscribedRef.current) return;
    subscribedRef.current = true;
    setLoading(true);
    socket.emit('projects_subscribe');
  }, []);

  const unsubscribe = useCallback(() => {
    if (!subscribedRef.current) return;
    subscribedRef.current = false;
    socket.emit('projects_unsubscribe');
  }, []);

  useEffect(() => {
    const onProjects = (data: ProjectsSnapshot) => {
      setSnapshot(data);
      setLoading(false);
    };

    const onConnect = () => {
      setConnected(true);
      // A reconnect creates a new server-side socket; re-subscribe if the tab
      // is still visible.
      if (document.visibilityState === 'visible') subscribe();
    };

    const onDisconnect = () => {
      setConnected(false);
      subscribedRef.current = false;
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') subscribe();
      else unsubscribe();
    };

    socket.on('projects', onProjects);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    document.addEventListener('visibilitychange', onVisibilityChange);

    setConnected(socket.connected);

    if (socket.connected && document.visibilityState === 'visible') {
      subscribe();
    }

    return () => {
      socket.off('projects', onProjects);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      unsubscribe();
    };
  }, [subscribe, unsubscribe]);

  const refresh = useCallback(() => {
    if (!subscribedRef.current) return;
    setLoading(true);
    socket.emit('projects_refresh');
  }, []);

  return { snapshot, loading, connected, refresh };
}
