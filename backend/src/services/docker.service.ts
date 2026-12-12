import http from 'http';
import https from 'https';
import os from 'os';
import { existsSync } from 'fs';
import type {
  ContainerMetric,
  ProjectMetric,
  ProjectsSnapshot,
  ProjectsStorageSnapshot,
  StorageContainerMetric,
  StorageProjectMetric,
} from '@vps-metrics/shared';

const DEFAULT_DOCKER_HOST = process.platform === 'win32'
  ? 'npipe:////./pipe/docker_engine'
  : 'unix:///var/run/docker.sock';
const DEFAULT_REFRESH_MS = 15000;
const DEFAULT_MAX_CONTAINERS = 30;
const DEFAULT_REQUEST_TIMEOUT_MS = 2000;
const DEFAULT_LIST_CACHE_MS = 60000;
const DEFAULT_STORAGE_TIMEOUT_MS = 60000;
const DEFAULT_STORAGE_COOLDOWN_MS = 10000;
const MAX_CONCURRENCY = 4;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_STORAGE_RESPONSE_BYTES = 16 * 1024 * 1024;

type ProjectsEnabledSetting = 'auto' | 'always' | 'never';

interface ProjectsConfig {
  enabled: boolean;
  enabledSetting: ProjectsEnabledSetting;
  dockerHost: string;
  refreshMs: number;
  maxContainers: number;
  requestTimeoutMs: number;
  listCacheMs: number;
  storageTimeoutMs: number;
  storageCooldownMs: number;
}

interface DockerContainer {
  Id: string;
  Names?: string[];
  Image?: string;
  State?: string;
  Status?: string;
  Created?: number;
  Labels?: Record<string, string> | null;
  Mounts?: DockerMount[] | null;
}

interface DockerMount {
  Type?: string;
  Name?: string;
  Source?: string;
  Destination?: string;
}

interface DockerStorageContainer {
  Id?: string;
  Names?: string[];
  Image?: string;
  State?: string;
  Status?: string;
  Labels?: Record<string, string> | null;
  Mounts?: DockerMount[] | null;
  SizeRw?: number;
}

interface DockerStorageVolume {
  Name?: string;
  UsageData?: { Size?: number; RefCount?: number } | null;
}

interface DockerStorageResponse {
  LayersSize?: number;
  Containers?: DockerStorageContainer[] | null;
  Volumes?: DockerStorageVolume[] | null;
  BuildCache?: Array<{ Size?: number }> | null;
}

interface DockerStats {
  read?: string;
  cpu_stats?: {
    cpu_usage?: {
      total_usage?: number;
      percpu_usage?: number[] | null;
    };
    system_cpu_usage?: number;
    online_cpus?: number;
  };
  memory_stats?: {
    usage?: number;
    limit?: number;
    stats?: Record<string, number> | null;
  };
  networks?: Record<string, { rx_bytes?: number; tx_bytes?: number }> | null;
  blkio_stats?: {
    io_service_bytes_recursive?: Array<{ op?: string; value?: number }> | null;
  };
}

interface ContainerSampleState {
  at: number;
  cpuTotal: number;
  systemCpu: number;
  rxBytes: number;
  txBytes: number;
  readBytes: number;
  writeBytes: number;
}

type DockerEndpoint =
  | { kind: 'socket'; socketPath: string }
  | { kind: 'tcp'; protocol: 'http' | 'https'; host: string; port: number };

class DockerApiError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = 'DockerApiError';
  }
}

const dockerHost = process.env.DOCKER_HOST?.trim() || DEFAULT_DOCKER_HOST;
const enabledSetting = parseEnabledSetting(process.env.DOCKER_METRICS_ENABLED);

const config: ProjectsConfig = {
  enabled: resolveEnabled(enabledSetting, dockerHost),
  enabledSetting,
  dockerHost,
  refreshMs: clampInt(process.env.PROJECTS_REFRESH_MS, DEFAULT_REFRESH_MS, 5000, 60000),
  maxContainers: clampInt(process.env.PROJECTS_MAX_CONTAINERS, DEFAULT_MAX_CONTAINERS, 1, 100),
  requestTimeoutMs: clampInt(process.env.PROJECTS_REQUEST_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, 1000, 10000),
  listCacheMs: clampInt(process.env.PROJECTS_LIST_CACHE_MS, DEFAULT_LIST_CACHE_MS, 15000, 300000),
  storageTimeoutMs: clampInt(process.env.PROJECTS_STORAGE_TIMEOUT_MS, DEFAULT_STORAGE_TIMEOUT_MS, 5000, 120000),
  storageCooldownMs: clampInt(process.env.PROJECTS_STORAGE_COOLDOWN_MS, DEFAULT_STORAGE_COOLDOWN_MS, 2000, 60000),
};

let endpoint: DockerEndpoint | null = null;
let endpointError: string | null = null;
let endpointInitialized = false;

let apiPrefixPromise: Promise<string> | null = null;
let listCache: { at: number; containers: DockerContainer[] } | null = null;
let lastSuccessful: ProjectsSnapshot | null = null;
let lastSnapshot: ProjectsSnapshot | null = null;
let lastSnapshotAt = 0;
let inFlight: Promise<ProjectsSnapshot> | null = null;
let failureCount = 0;
let nextAttemptAt = 0;
let lastErrorLogAt = 0;

let lastStorageSnapshot: ProjectsStorageSnapshot | null = null;
let lastSuccessfulStorage: ProjectsStorageSnapshot | null = null;
let storageInFlight: Promise<ProjectsStorageSnapshot> | null = null;
let lastStorageAttemptAt = 0;

const sampleState = new Map<string, ContainerSampleState>();
const lastCpu = new Map<string, number>();

function parseEnabledSetting(value: string | undefined): ProjectsEnabledSetting {
  if (value === undefined) return 'auto';
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === 'auto') return 'auto';
  if (['1', 'true', 'yes', 'on', 'always'].includes(normalized)) return 'always';
  if (['0', 'false', 'no', 'off', 'never', 'disabled'].includes(normalized)) return 'never';
  return 'auto';
}

function dockerEndpointExists(value: string): boolean {
  try {
    const target = parseDockerEndpoint(value);
    // A TCP proxy is treated as configured consent; we cannot probe it
    // synchronously without blocking startup.
    if (target.kind === 'tcp') return true;
    return existsSync(target.socketPath);
  } catch {
    return false;
  }
}

function resolveEnabled(setting: ProjectsEnabledSetting, host: string): boolean {
  if (setting === 'always') return true;
  if (setting === 'never') return false;
  return dockerEndpointExists(host);
}

function clampInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function getEndpoint(): DockerEndpoint {
  if (endpointInitialized) {
    if (endpointError) throw new Error(endpointError);
    return endpoint as DockerEndpoint;
  }

  endpointInitialized = true;

  try {
    endpoint = parseDockerEndpoint(config.dockerHost);
    endpointError = null;
  } catch (error) {
    endpointError = error instanceof Error ? error.message : 'Invalid DOCKER_HOST';
  }

  if (endpointError) throw new Error(endpointError);
  return endpoint as DockerEndpoint;
}

function parseDockerEndpoint(value: string): DockerEndpoint {
  if (value.startsWith('unix://')) {
    const socketPath = value.slice('unix://'.length);
    if (!socketPath) throw new Error('DOCKER_HOST has an empty unix socket path');
    return { kind: 'socket', socketPath };
  }

  if (value.startsWith('npipe://')) {
    const socketPath = value.slice('npipe://'.length).replace(/\//g, '\\');
    if (!socketPath) throw new Error('DOCKER_HOST has an empty named pipe path');
    return { kind: 'socket', socketPath };
  }

  if (value.startsWith('tcp://')) {
    const url = new URL(value);
    return {
      kind: 'tcp',
      protocol: url.protocol === 'https:' ? 'https' : 'http',
      host: stripIpv6Brackets(url.hostname),
      port: Number(url.port || 2375),
    };
  }

  if (value.startsWith('http://') || value.startsWith('https://')) {
    const url = new URL(value);
    return {
      kind: 'tcp',
      protocol: url.protocol === 'https:' ? 'https' : 'http',
      host: stripIpv6Brackets(url.hostname),
      port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
    };
  }

  // Bare Unix socket path or Windows named pipe.
  if (value.includes('\\pipe\\')) return { kind: 'socket', socketPath: value };
  if (value.startsWith('/')) return { kind: 'socket', socketPath: value };

  throw new Error(`Unsupported DOCKER_HOST: ${value}`);
}

function stripIpv6Brackets(host: string): string {
  return host.replace(/^\[/, '').replace(/\]$/, '');
}

function requestJson<T>(
  target: DockerEndpoint,
  path: string,
  timeoutMs: number,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const isTcp = target.kind === 'tcp';
    const transport = isTcp && target.protocol === 'https' ? https : http;
    const options: http.RequestOptions = {
      method: 'GET',
      path,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'vps-metrics-projects',
      },
    };

    if (target.kind === 'tcp') {
      options.host = target.host;
      options.port = target.port;
    } else {
      options.socketPath = target.socketPath;
    }

    const req = transport.request(options, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;

      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy(new Error('Docker API response exceeded the size limit'));
          return;
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const statusCode = res.statusCode ?? 0;

        if (statusCode < 200 || statusCode >= 300) {
          reject(new DockerApiError(`Docker API responded ${statusCode}`, statusCode));
          return;
        }

        try {
          resolve(JSON.parse(body || '{}') as T);
        } catch {
          reject(new Error('Docker API returned invalid JSON'));
        }
      });

      res.on('error', reject);
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Docker API timeout after ${timeoutMs} ms`));
    });
    req.on('error', reject);
    req.end();
  });
}

async function getApiPrefix(target: DockerEndpoint): Promise<string> {
  if (!apiPrefixPromise) {
    apiPrefixPromise = requestJson<{ ApiVersion?: string }>(target, '/version', config.requestTimeoutMs)
      .then((version) => (version.ApiVersion ? `/v${version.ApiVersion}` : ''))
      .catch(() => '');
  }

  return apiPrefixPromise;
}

async function getRunningContainers(target: DockerEndpoint, prefix: string, force: boolean): Promise<DockerContainer[]> {
  if (!force && listCache && Date.now() - listCache.at < config.listCacheMs) {
    return listCache.containers;
  }

  const containers = await requestJson<DockerContainer[]>(
    target,
    `${prefix}/containers/json?all=0`,
    config.requestTimeoutMs,
  );

  if (!Array.isArray(containers)) {
    throw new Error('Docker API returned an invalid container list');
  }

  const running = containers.filter((container) => container.State === 'running');
  listCache = { at: Date.now(), containers: running };
  return running;
}

function selectContainers(containers: DockerContainer[]): DockerContainer[] {
  if (containers.length <= config.maxContainers) return containers;

  return [...containers]
    .sort((a, b) => {
      const cpuDelta = (lastCpu.get(b.Id) ?? 0) - (lastCpu.get(a.Id) ?? 0);
      if (cpuDelta !== 0) return cpuDelta;
      return (b.Created ?? 0) - (a.Created ?? 0);
    })
    .slice(0, config.maxContainers);
}

function labelsOf(container: DockerContainer): Record<string, string> {
  return container.Labels ?? {};
}

function containerName(container: DockerContainer): string {
  return container.Names?.[0]?.replace(/^\//, '') || container.Id.slice(0, 12);
}

function projectName(container: DockerContainer): string {
  const labels = labelsOf(container);
  return (
    labels['coolify.projectName'] ||
    labels['com.docker.compose.project'] ||
    'Standalone'
  );
}

function serviceName(container: DockerContainer): string {
  const labels = labelsOf(container);
  return (
    labels['coolify.serviceName'] ||
    labels['com.docker.compose.service'] ||
    containerName(container)
  );
}

function statsMemoryCache(stats: DockerStats): number {
  const values = stats.memory_stats?.stats;
  if (!values) return 0;
  return Number(values.total_inactive_file ?? values.inactive_file ?? 0);
}

function statsNetwork(stats: DockerStats): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;

  for (const network of Object.values(stats.networks ?? {})) {
    rx += Number(network?.rx_bytes ?? 0);
    tx += Number(network?.tx_bytes ?? 0);
  }

  return { rx, tx };
}

function statsBlockIO(stats: DockerStats): { read: number; write: number } {
  let read = 0;
  let write = 0;

  for (const entry of stats.blkio_stats?.io_service_bytes_recursive ?? []) {
    const value = Number(entry?.value ?? 0);
    if (entry?.op === 'Read') read += value;
    if (entry?.op === 'Write') write += value;
  }

  return { read, write };
}

function buildContainerMetric(container: DockerContainer, stats: DockerStats | null, now: number): ContainerMetric {
  const name = containerName(container);
  const state = container.State ?? 'unknown';
  const createdAt = container.Created ? new Date(container.Created * 1000).toISOString() : new Date(0).toISOString();
  const uptimeSeconds = container.Created ? Math.max(0, Math.floor(now / 1000 - container.Created)) : 0;
  const previous = sampleState.get(container.Id);

  if (!stats) {
    return {
      id: container.Id,
      name,
      project: projectName(container),
      service: serviceName(container),
      image: container.Image ?? '',
      state,
      status: container.Status ?? '',
      createdAt,
      uptimeSeconds,
      statsAvailable: false,
      networkAvailable: false,
      blockIoAvailable: false,
      cpuPercent: 0,
      memoryUsed: 0,
      memoryLimit: 0,
      memoryPercent: 0,
      networkRxBytes: 0,
      networkTxBytes: 0,
      networkRxRate: 0,
      networkTxRate: 0,
      blockReadBytes: 0,
      blockWriteBytes: 0,
      blockReadRate: 0,
      blockWriteRate: 0,
    };
  }

  const cpuTotal = Number(stats.cpu_stats?.cpu_usage?.total_usage ?? 0);
  const systemCpu = Number(stats.cpu_stats?.system_cpu_usage ?? 0);
  const onlineCpus = Number(
    stats.cpu_stats?.online_cpus ??
    stats.cpu_stats?.cpu_usage?.percpu_usage?.length ??
    os.cpus().length,
  );

  let cpuPercent = 0;
  if (previous && cpuTotal >= previous.cpuTotal && systemCpu > previous.systemCpu) {
    const cpuDelta = cpuTotal - previous.cpuTotal;
    const systemDelta = systemCpu - previous.systemCpu;
    cpuPercent = Math.min(10000, Math.max(0, (cpuDelta / systemDelta) * onlineCpus * 100));
  }

  const memoryUsage = Number(stats.memory_stats?.usage ?? 0);
  const memoryCache = statsMemoryCache(stats);
  const memoryUsed = Math.max(0, memoryUsage - memoryCache);
  const rawLimit = Number(stats.memory_stats?.limit ?? 0);
  const hostMemory = os.totalmem();
  const memoryLimit = rawLimit > 0 && rawLimit < hostMemory * 0.99 ? rawLimit : 0;
  const memoryPercent = memoryLimit > 0 ? Math.min(100, Math.max(0, (memoryUsed / memoryLimit) * 100)) : 0;

  const network = statsNetwork(stats);
  const block = statsBlockIO(stats);
  const networkAvailable = Boolean(stats.networks && Object.keys(stats.networks).length > 0);
  const blockIoAvailable = Array.isArray(stats.blkio_stats?.io_service_bytes_recursive)
    && stats.blkio_stats.io_service_bytes_recursive.length > 0;
  const elapsed = previous ? (now - previous.at) / 1000 : 0;
  const safeElapsed = elapsed > 0 ? elapsed : 0;

  const networkRxRate = previous ? Math.max(0, network.rx - previous.rxBytes) / safeElapsed : 0;
  const networkTxRate = previous ? Math.max(0, network.tx - previous.txBytes) / safeElapsed : 0;
  const blockReadRate = previous ? Math.max(0, block.read - previous.readBytes) / safeElapsed : 0;
  const blockWriteRate = previous ? Math.max(0, block.write - previous.writeBytes) / safeElapsed : 0;

  sampleState.set(container.Id, {
    at: now,
    cpuTotal,
    systemCpu,
    rxBytes: network.rx,
    txBytes: network.tx,
    readBytes: block.read,
    writeBytes: block.write,
  });

  return {
    id: container.Id,
    name,
    project: projectName(container),
    service: serviceName(container),
    image: container.Image ?? '',
    state,
    status: container.Status ?? '',
    createdAt,
    uptimeSeconds,
    statsAvailable: true,
    networkAvailable,
    blockIoAvailable,
    cpuPercent: Number.isFinite(cpuPercent) ? cpuPercent : 0,
    memoryUsed,
    memoryLimit,
    memoryPercent: Number.isFinite(memoryPercent) ? memoryPercent : 0,
    networkRxBytes: network.rx,
    networkTxBytes: network.tx,
    networkRxRate: Number.isFinite(networkRxRate) ? networkRxRate : 0,
    networkTxRate: Number.isFinite(networkTxRate) ? networkTxRate : 0,
    blockReadBytes: block.read,
    blockWriteBytes: block.write,
    blockReadRate: Number.isFinite(blockReadRate) ? blockReadRate : 0,
    blockWriteRate: Number.isFinite(blockWriteRate) ? blockWriteRate : 0,
  };
}

async function getContainerStats(container: DockerContainer, target: DockerEndpoint, prefix: string): Promise<ContainerMetric> {
  const path = `${prefix}/containers/${encodeURIComponent(container.Id)}/stats?stream=false&one-shot=true`;

  try {
    const stats = await requestJson<DockerStats>(target, path, config.requestTimeoutMs);
    return buildContainerMetric(container, stats, Date.now());
  } catch (error) {
    if (error instanceof DockerApiError && (error.statusCode === 404 || error.statusCode === 409)) {
      // Container disappeared between the list and stats calls; the next
      // snapshot will drop it. Return an explicit unavailable metric.
      return buildContainerMetric(container, null, Date.now());
    }

    return buildContainerMetric(container, null, Date.now());
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = [];

  for (let index = 0; index < items.length; index += limit) {
    const chunk = items.slice(index, index + limit);
    const chunkResults = await Promise.allSettled(chunk.map(worker));
    results.push(...chunkResults);
  }

  return results;
}

function buildProjects(containers: ContainerMetric[]): ProjectMetric[] {
  const projects = new Map<string, ProjectMetric>();

  for (const container of containers) {
    let project = projects.get(container.project);

    if (!project) {
      project = {
        name: container.project,
        containerCount: 0,
        statsAvailable: false,
        // Project totals are only shown when every container has the metric;
        // otherwise a partial sum could look like the real project total.
        networkAvailable: true,
        blockIoAvailable: true,
        cpuPercent: 0,
        memoryUsed: 0,
        memoryLimit: 0,
        networkRxRate: 0,
        networkTxRate: 0,
        blockReadRate: 0,
        blockWriteRate: 0,
        containers: [],
      };
      projects.set(container.project, project);
    }

    project.containerCount += 1;
    project.statsAvailable = project.statsAvailable || container.statsAvailable;
    project.networkAvailable = project.networkAvailable && container.networkAvailable;
    project.blockIoAvailable = project.blockIoAvailable && container.blockIoAvailable;
    project.cpuPercent += container.cpuPercent;
    project.memoryUsed += container.memoryUsed;
    project.memoryLimit += container.memoryLimit;
    project.networkRxRate += container.networkRxRate;
    project.networkTxRate += container.networkTxRate;
    project.blockReadRate += container.blockReadRate;
    project.blockWriteRate += container.blockWriteRate;
    project.containers.push(container);
  }

  const result = [...projects.values()];

  for (const project of result) {
    // Only show a project memory limit when every container has one;
    // otherwise the total would be partial and could look smaller than used.
    if (project.containers.some((container) => container.memoryLimit <= 0)) {
      project.memoryLimit = 0;
    }

    project.containers.sort((a, b) => {
      const cpuDelta = b.cpuPercent - a.cpuPercent;
      if (cpuDelta !== 0) return cpuDelta;
      return b.memoryUsed - a.memoryUsed;
    });
  }

  return result.sort((a, b) => {
    const cpuDelta = b.cpuPercent - a.cpuPercent;
    if (cpuDelta !== 0) return cpuDelta;
    return b.memoryUsed - a.memoryUsed;
  });
}

function disabledMessage(): string {
  return config.enabledSetting === 'never'
    ? 'Docker metrics are disabled by DOCKER_METRICS_ENABLED=false. Set it to auto (or remove it) to enable socket auto-detection.'
    : `Docker socket not detected (${config.dockerHost}). Mount /var/run/docker.sock in Coolify (read-only) and redeploy, or set DOCKER_HOST to enable Docker Projects automatically.`;
}

function disabledSnapshot(): ProjectsSnapshot {
  return {
    enabled: false,
    available: false,
    stale: false,
    timestamp: new Date().toISOString(),
    error: disabledMessage(),
    cpuCores: os.cpus().length,
    hostMemoryTotal: os.totalmem(),
    projects: [],
  };
}

function emptyDockerUsage(): ProjectsStorageSnapshot['docker'] {
  return {
    layersBytes: 0,
    buildCacheBytes: 0,
    volumesBytes: 0,
    containersWritableBytes: 0,
  };
}

function disabledStorageSnapshot(): ProjectsStorageSnapshot {
  return {
    enabled: false,
    available: false,
    stale: false,
    timestamp: new Date().toISOString(),
    error: disabledMessage(),
    projects: [],
    docker: emptyDockerUsage(),
  };
}

function storageErrorSnapshot(message: string): ProjectsStorageSnapshot {
  return {
    enabled: true,
    available: false,
    stale: Boolean(lastSuccessfulStorage),
    timestamp: lastSuccessfulStorage?.timestamp ?? new Date().toISOString(),
    error: message,
    projects: lastSuccessfulStorage?.projects ?? [],
    docker: lastSuccessfulStorage?.docker ?? emptyDockerUsage(),
  };
}

function errorSnapshot(message: string): ProjectsSnapshot {
  return {
    enabled: true,
    available: false,
    stale: Boolean(lastSuccessful),
    timestamp: lastSuccessful?.timestamp ?? new Date().toISOString(),
    error: message,
    cpuCores: os.cpus().length,
    hostMemoryTotal: os.totalmem(),
    projects: lastSuccessful?.projects ?? [],
  };
}

function safeBytes(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function buildStorageSnapshot(
  data: DockerStorageResponse,
  listedContainers: DockerContainer[],
  at: number,
): ProjectsStorageSnapshot {
  const listedById = new Map<string, DockerContainer>();
  for (const container of listedContainers) {
    if (container.Id) listedById.set(container.Id, container);
  }

  const volumeSizes = new Map<string, number>();
  for (const volume of data.Volumes ?? []) {
    if (!volume.Name) continue;
    volumeSizes.set(volume.Name, safeBytes(volume.UsageData?.Size));
  }

  const containers: StorageContainerMetric[] = [];
  const containerVolumeNames = new Map<string, Set<string>>();

  for (const raw of data.Containers ?? []) {
    const id = raw.Id;
    if (!id) continue;

    const listed = listedById.get(id);
    const rawLabels = raw.Labels ?? {};
    const labels = Object.keys(rawLabels).length > 0 ? rawLabels : (listed?.Labels ?? {});
    const rawMounts = raw.Mounts ?? [];
    const mounts = rawMounts.length > 0 ? rawMounts : (listed?.Mounts ?? []);
    const name = raw.Names?.[0]?.replace(/^\//, '')
      || listed?.Names?.[0]?.replace(/^\//, '')
      || id.slice(0, 12);
    const project = labels['coolify.projectName'] || labels['com.docker.compose.project'] || 'Standalone';
    const service = labels['coolify.serviceName'] || labels['com.docker.compose.service'] || name;

    const volumeNames = new Set<string>();
    let bindMountCount = 0;
    for (const mount of mounts) {
      if (mount.Type === 'volume' && mount.Name) volumeNames.add(mount.Name);
      else if (mount.Type === 'bind') bindMountCount += 1;
    }

    let volumeBytes = 0;
    for (const volumeName of volumeNames) {
      volumeBytes += volumeSizes.get(volumeName) ?? 0;
    }

    const writableLayerBytes = safeBytes(raw.SizeRw);
    const totalBytes = writableLayerBytes + volumeBytes;

    containers.push({
      id,
      name,
      project,
      service,
      image: raw.Image || listed?.Image || '',
      state: raw.State || listed?.State || 'unknown',
      status: raw.Status || listed?.Status || '',
      writableLayerBytes,
      volumeBytes,
      totalBytes,
      bindMountCount,
    });
    containerVolumeNames.set(id, volumeNames);
  }

  const projectMap = new Map<string, StorageProjectMetric>();
  const projectVolumeNames = new Map<string, Set<string>>();

  for (const container of containers) {
    let project = projectMap.get(container.project);
    if (!project) {
      project = {
        name: container.project,
        containerCount: 0,
        writableLayerBytes: 0,
        volumeBytes: 0,
        totalBytes: 0,
        bindMountCount: 0,
        containers: [],
      };
      projectMap.set(container.project, project);
      projectVolumeNames.set(container.project, new Set());
    }

    project.containerCount += 1;
    project.writableLayerBytes += container.writableLayerBytes;
    project.bindMountCount += container.bindMountCount;

    const uniqueVolumes = projectVolumeNames.get(container.project)!;
    for (const volumeName of containerVolumeNames.get(container.id) ?? []) {
      if (uniqueVolumes.has(volumeName)) continue;
      uniqueVolumes.add(volumeName);
      project.volumeBytes += volumeSizes.get(volumeName) ?? 0;
    }

    project.totalBytes = project.writableLayerBytes + project.volumeBytes;
    project.containers.push(container);
  }

  const projects = [...projectMap.values()];
  for (const project of projects) {
    project.totalBytes = project.writableLayerBytes + project.volumeBytes;
    project.containers.sort((a, b) => b.totalBytes - a.totalBytes);
  }
  projects.sort((a, b) => b.totalBytes - a.totalBytes);

  const docker = {
    layersBytes: safeBytes(data.LayersSize),
    buildCacheBytes: (data.BuildCache ?? []).reduce((total, entry) => total + safeBytes(entry.Size), 0),
    volumesBytes: [...volumeSizes.values()].reduce((total, size) => total + size, 0),
    containersWritableBytes: containers.reduce((total, container) => total + container.writableLayerBytes, 0),
  };

  return {
    enabled: true,
    available: true,
    stale: false,
    timestamp: new Date(at).toISOString(),
    projects,
    docker,
  };
}

async function collectProjectsStorage(): Promise<ProjectsStorageSnapshot> {
  const at = Date.now();

  try {
    const target = getEndpoint();
    const prefix = await getApiPrefix(target);
    const [storageResult, listResult] = await Promise.allSettled([
      requestJson<DockerStorageResponse>(
        target,
        `${prefix}/system/df`,
        config.storageTimeoutMs,
        MAX_STORAGE_RESPONSE_BYTES,
      ),
      requestJson<DockerContainer[]>(target, `${prefix}/containers/json?all=1`, config.requestTimeoutMs),
    ]);

    if (storageResult.status === 'rejected') {
      throw storageResult.reason;
    }

    const listed = listResult.status === 'fulfilled' && Array.isArray(listResult.value)
      ? listResult.value
      : [];
    const snapshot = buildStorageSnapshot(storageResult.value, listed, at);

    lastSuccessfulStorage = snapshot;
    lastStorageSnapshot = snapshot;
    lastStorageAttemptAt = Date.now();
    return snapshot;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Docker storage measurement failed';
    console.error(`[Projects] Storage measurement error: ${message}`);

    const snapshot = storageErrorSnapshot(message);
    lastStorageSnapshot = snapshot;
    lastStorageAttemptAt = Date.now();
    return snapshot;
  }
}

/**
 * Storage is explicitly manual: callers should only invoke this from a user
 * action. The result is cached; no timer calls this function.
 */
export async function getProjectsStorageSnapshot(): Promise<ProjectsStorageSnapshot> {
  if (!config.enabled) return disabledStorageSnapshot();

  if (storageInFlight) return storageInFlight;

  // Protect Docker from repeated clicks. The cached result is returned without
  // touching the daemon during the cooldown window.
  if (lastStorageSnapshot && Date.now() - lastStorageAttemptAt < config.storageCooldownMs) {
    return lastStorageSnapshot;
  }

  storageInFlight = collectProjectsStorage().finally(() => {
    storageInFlight = null;
  });

  return storageInFlight;
}

function logDockerError(error: unknown): void {
  const now = Date.now();
  if (now - lastErrorLogAt < 60000) return;
  lastErrorLogAt = now;
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[Projects] Docker metrics error: ${message}`);
}

function scheduleFailureBackoff(): number {
  failureCount += 1;
  const delay = Math.min(120000, 30000 * Math.pow(2, Math.max(0, failureCount - 1)));
  nextAttemptAt = Date.now() + delay;
  return delay;
}

async function collectProjects(forceList: boolean): Promise<ProjectsSnapshot> {
  try {
    const target = getEndpoint();
    const prefix = await getApiPrefix(target);
    const running = await getRunningContainers(target, prefix, forceList);
    const selected = selectContainers(running);
    const results = await mapWithConcurrency(selected, MAX_CONCURRENCY, (container) =>
      getContainerStats(container, target, prefix),
    );

    const containers = results
      .filter((result): result is PromiseFulfilledResult<ContainerMetric> => result.status === 'fulfilled')
      .map((result) => result.value);

    const selectedIds = new Set(containers.map((container) => container.id));
    for (const id of sampleState.keys()) {
      if (!selectedIds.has(id)) sampleState.delete(id);
    }

    for (const container of containers) {
      if (container.statsAvailable) lastCpu.set(container.id, container.cpuPercent);
    }
    for (const id of lastCpu.keys()) {
      if (!selectedIds.has(id)) lastCpu.delete(id);
    }

    const statsUnavailable = containers.filter((container) => !container.statsAvailable).length;
    const allStatsUnavailable = containers.length > 0 && statsUnavailable === containers.length;
    const error = statsUnavailable > 0
      ? `${statsUnavailable}/${containers.length} containers did not return stats. Check Docker API availability or the stats endpoint permissions.`
      : undefined;

    const snapshot: ProjectsSnapshot = {
      enabled: true,
      available: true,
      stale: false,
      timestamp: new Date().toISOString(),
      cpuCores: os.cpus().length,
      hostMemoryTotal: os.totalmem(),
      error,
      projects: buildProjects(containers),
    };

    lastSuccessful = snapshot;
    lastSnapshot = snapshot;
    lastSnapshotAt = Date.now();

    if (allStatsUnavailable) {
      // The list works but the stats endpoint does not. Invalidate the list
      // cache so the next probe can distinguish a dead daemon from a proxy ACL
      // problem, and slow down retries so a broken ACL cannot cause a request
      // storm every interval.
      listCache = null;
      logDockerError(new Error(error));
      scheduleFailureBackoff();
    } else {
      failureCount = 0;
      nextAttemptAt = 0;
    }

    return snapshot;
  } catch (error) {
    logDockerError(error);
    scheduleFailureBackoff();

    const message = error instanceof Error ? error.message : 'Docker metrics unavailable';
    const snapshot = errorSnapshot(message);
    lastSnapshot = snapshot;
    lastSnapshotAt = Date.now();
    return snapshot;
  }
}

export function getProjectsConfig(): ProjectsConfig {
  return config;
}

export function isProjectsEnabled(): boolean {
  return config.enabled;
}

export function describeDockerHost(): string {
  if (config.dockerHost.startsWith('unix://')) return config.dockerHost;
  if (config.dockerHost.startsWith('npipe://')) return 'npipe';
  try {
    const url = new URL(config.dockerHost.startsWith('tcp://') ? config.dockerHost.replace('tcp://', 'http://') : config.dockerHost);
    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}`;
  } catch {
    return 'configured endpoint';
  }
}

export async function getProjectsSnapshot(force = false, forceList = false): Promise<ProjectsSnapshot> {
  if (!config.enabled) return disabledSnapshot();

  const now = Date.now();

  if (!force && lastSnapshot && now - lastSnapshotAt < config.refreshMs) {
    return lastSnapshot;
  }

  // Automatic ticks respect the exponential backoff. A manual refresh
  // (forceList=true) is allowed to probe immediately.
  if (now < nextAttemptAt && lastSnapshot && !forceList) {
    return lastSnapshot;
  }

  if (inFlight) return inFlight;

  inFlight = collectProjects(forceList).finally(() => {
    inFlight = null;
  });

  return inFlight;
}
