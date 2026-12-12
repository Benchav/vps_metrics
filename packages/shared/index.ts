export interface SystemMetrics {
  serverVersion: string;
  timestamp: string;
  cpu: {
    manufacturer: string;
    brand: string;
    cores: number;
    physicalCores: number;
    speed: number;
    speedMax: number;
    load: number;
    loadUser: number;
    loadSystem: number;
  };
  memory: {
    total: number;
    used: number;
    free: number;
    buffcache: number;
    available: number;
    swapTotal: number;
    swapUsed: number;
    usagePercentage: number;
  };
  disks: Array<{
    fs: string;
    type: string;
    size: number;
    used: number;
    usePercentage: number;
  }>;
  diskIO: {
    readSpeed: number;
    writeSpeed: number;
    readOps: number;
    writeOps: number;
  } | null;
  network: {
    interface: string;
    rx_sec: number;
    tx_sec: number;
    rx_bytes: number;
    tx_bytes: number;
  } | null;
  os: {
    platform: string;
    distro: string;
    release: string;
    uptime: number;
  };
  alerts: SystemAlert[];
}

export interface SystemAlert {
  id: string;
  timestamp: string;
  type: 'cpu' | 'ram' | 'disk' | 'network';
  level: 'warning' | 'danger';
  message: string;
  value: number;
}

export interface ContainerMetric {
  id: string;
  name: string;
  project: string;
  service: string;
  image: string;
  state: string;
  status: string;
  createdAt: string;
  uptimeSeconds: number;
  statsAvailable: boolean;
  networkAvailable: boolean;
  blockIoAvailable: boolean;
  cpuPercent: number;
  memoryUsed: number;
  memoryLimit: number;
  memoryPercent: number;
  networkRxBytes: number;
  networkTxBytes: number;
  networkRxRate: number;
  networkTxRate: number;
  blockReadBytes: number;
  blockWriteBytes: number;
  blockReadRate: number;
  blockWriteRate: number;
}

export interface ProjectMetric {
  name: string;
  containerCount: number;
  statsAvailable: boolean;
  networkAvailable: boolean;
  blockIoAvailable: boolean;
  cpuPercent: number;
  memoryUsed: number;
  memoryLimit: number;
  networkRxRate: number;
  networkTxRate: number;
  blockReadRate: number;
  blockWriteRate: number;
  containers: ContainerMetric[];
}

export interface ProjectsSnapshot {
  enabled: boolean;
  available: boolean;
  stale: boolean;
  timestamp: string;
  error?: string;
  cpuCores: number;
  hostMemoryTotal: number;
  projects: ProjectMetric[];
}

export interface StorageContainerMetric {
  id: string;
  name: string;
  project: string;
  service: string;
  image: string;
  state: string;
  status: string;
  writableLayerBytes: number;
  volumeBytes: number;
  totalBytes: number;
  bindMountCount: number;
}

export interface StorageProjectMetric {
  name: string;
  containerCount: number;
  writableLayerBytes: number;
  volumeBytes: number;
  totalBytes: number;
  bindMountCount: number;
  containers: StorageContainerMetric[];
}

export interface ProjectsStorageSnapshot {
  enabled: boolean;
  available: boolean;
  stale: boolean;
  timestamp: string;
  error?: string;
  projects: StorageProjectMetric[];
  docker: {
    layersBytes: number;
    buildCacheBytes: number;
    volumesBytes: number;
    containersWritableBytes: number;
  };
}
