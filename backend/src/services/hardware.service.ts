import { promises as fs } from 'fs';
import os from 'os';
import type { SystemMetrics } from '@vps-metrics/shared';

/**
 * Native Linux metrics collector.
 *
 * Everything is read directly from /proc, /etc and statfs — no shell
 * subprocesses and no `systeminformation` calls. This keeps the event loop
 * free and avoids the CPU spikes caused by `df`, `lsblk` and `cat` pipelines.
 *
 * The returned object intentionally matches the existing frontend contract:
 * Omit<SystemMetrics, 'serverVersion' | 'timestamp' | 'alerts'>.
 */
export type HardwareMetrics = Omit<SystemMetrics, 'serverVersion' | 'timestamp' | 'alerts'>;

const PROC_STAT = '/proc/stat';
const PROC_MEMINFO = '/proc/meminfo';
const PROC_MOUNTS = '/proc/mounts';
const PROC_DISKSTATS = '/proc/diskstats';
const PROC_NET_DEV = '/proc/net/dev';
const PROC_NET_ROUTE = '/proc/net/route';
const PROC_CPUINFO = '/proc/cpuinfo';
const OS_RELEASE = '/etc/os-release';

const SECTOR_BYTES = 512;
const MAX_PERCENTAGE = 100;

// Pseudo filesystems that should never be shown as usable storage.
const IGNORED_FS_TYPES = new Set([
  'squashfs',
  'tmpfs',
  'devtmpfs',
  'proc',
  'sysfs',
  'cgroup',
  'cgroup2',
  'devpts',
  'mqueue',
  'debugfs',
  'tracefs',
  'securityfs',
  'pstore',
  'bpf',
  'autofs',
  'configfs',
  'fusectl',
  'binfmt_misc',
  'nsfs',
  'ramfs',
  'hugetlbfs',
  'rpc_pipefs',
  'selinuxfs',
  'efivarfs',
]);

// Whole physical block devices only. Partitions, device-mapper and md RAID
// devices are excluded: md/dm expose stacked I/O on top of the physical disks,
// so summing both would count the same operation twice.
const WHOLE_DISK_RE = /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;
const EXCLUDED_DISK_RE = /^(loop|ram|fd|sr|dm-|zram|nbd|md)/;

interface CpuTimes {
  user: number;
  nice: number;
  system: number;
  idle: number;
  iowait: number;
  irq: number;
  softirq: number;
  steal: number;
}

interface CpuSnapshot {
  at: number;
  times: CpuTimes;
}

interface CpuLoad {
  load: number;
  loadUser: number;
  loadSystem: number;
}

interface CpuInfo {
  manufacturer: string;
  brand: string;
  cores: number;
  physicalCores: number;
  speed: number;
  speedMax: number;
}

interface OsInfo {
  distro: string;
  release: string;
}

interface MountEntry {
  fs: string;
  mountpoint: string;
  type: string;
}

interface DiskSnapshot {
  at: number;
  sectorsRead: number;
  sectorsWritten: number;
  reads: number;
  writes: number;
}

interface NetworkSnapshot {
  at: number;
  iface: string;
  rx: number;
  tx: number;
}

interface FallbackCpuTime {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
}

interface FallbackCpuSnapshot {
  at: number;
  times: FallbackCpuTime[];
}

let prevCpu: CpuSnapshot | null = null;
let prevDisk: DiskSnapshot | null = null;
let prevNet: NetworkSnapshot | null = null;
let prevFallbackCpu: FallbackCpuSnapshot | null = null;

let cpuInfoCache: CpuInfo | null = null;
let osInfoCache: OsInfo | null = null;

function clampPercentage(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_PERCENTAGE, Math.max(0, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function sum(values: number[]): number {
  return values.reduce((acc, value) => acc + value, 0);
}

async function readOptional(path: string): Promise<string> {
  try {
    return await fs.readFile(path, 'utf8');
  } catch {
    return '';
  }
}

function parseCpuTimes(text: string): CpuTimes | null {
  const line = text.split('\n').find((entry) => entry.startsWith('cpu '));
  if (!line) return null;

  const values = line.trim().split(/\s+/).slice(1).map(Number);
  const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = values;

  return { user, nice, system, idle, iowait, irq, softirq, steal };
}

function computeCpuLoad(text: string, at: number): CpuLoad {
  const times = parseCpuTimes(text);
  if (!times) return { load: 0, loadUser: 0, loadSystem: 0 };

  const previous = prevCpu;
  prevCpu = { at, times };

  if (!previous) return { load: 0, loadUser: 0, loadSystem: 0 };

  const deltaUser = Math.max(0, times.user - previous.times.user);
  const deltaNice = Math.max(0, times.nice - previous.times.nice);
  const deltaSystem = Math.max(0, times.system - previous.times.system);
  const deltaIdle = Math.max(0, times.idle - previous.times.idle);
  const deltaIowait = Math.max(0, times.iowait - previous.times.iowait);
  const deltaIrq = Math.max(0, times.irq - previous.times.irq);
  const deltaSoftirq = Math.max(0, times.softirq - previous.times.softirq);
  const deltaSteal = Math.max(0, times.steal - previous.times.steal);

  const total = deltaUser + deltaNice + deltaSystem + deltaIdle + deltaIowait + deltaIrq + deltaSoftirq + deltaSteal;
  if (total <= 0) return { load: 0, loadUser: 0, loadSystem: 0 };

  const idle = deltaIdle + deltaIowait;

  return {
    load: clampPercentage(((total - idle) / total) * 100),
    loadUser: clampPercentage(((deltaUser + deltaNice) / total) * 100),
    loadSystem: clampPercentage(((deltaSystem + deltaIrq + deltaSoftirq) / total) * 100),
  };
}

function manufacturerFrom(vendor: string, brand: string): string {
  const value = `${vendor} ${brand}`;
  if (/intel/i.test(value)) return 'Intel';
  if (/amd/i.test(value)) return 'AMD';
  if (/arm|aarch/i.test(value)) return 'ARM';
  return vendor || 'Unknown';
}

// Some CPUs (e.g. "AMD Turion(tm) II Neo N40L ...") already include the
// manufacturer in the model name. Avoid rendering "AMD AMD Turion...".
function cleanBrand(manufacturer: string, brand: string): string {
  const trimmed = brand.trim();
  if (!manufacturer || manufacturer === 'Unknown') return trimmed || 'Unknown';
  const escaped = manufacturer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = trimmed.replace(new RegExp(`^${escaped}\\s+`, 'i'), '').trim();
  return stripped || trimmed;
}

function cpuInfoFromOs(cpus: os.CpuInfo[]): CpuInfo {
  const speeds = cpus.map((cpu) => cpu.speed / 1000);
  const rawBrand = cpus[0]?.model ?? 'Unknown';
  const manufacturer = manufacturerFrom('', rawBrand);
  const brand = cleanBrand(manufacturer, rawBrand);
  const speedMax = speeds.length ? Math.max(...speeds) : 0;

  return {
    manufacturer,
    brand,
    cores: cpus.length,
    physicalCores: cpus.length,
    speed: speeds.length ? round2(speeds[0]) : 0,
    speedMax: round2(speedMax),
  };
}

async function getCpuInfo(): Promise<CpuInfo> {
  if (cpuInfoCache) return cpuInfoCache;

  const text = await readOptional(PROC_CPUINFO);
  if (!text) {
    cpuInfoCache = cpuInfoFromOs(os.cpus());
    return cpuInfoCache;
  }

  const blocks = text.split(/\n\s*\n/).filter((block) => block.trim().length > 0);
  const processors: Array<Map<string, string>> = blocks.map((block) => {
    const fields = new Map<string, string>();
    for (const line of block.split('\n')) {
      const separator = line.indexOf(':');
      if (separator === -1) continue;
      fields.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
    }
    return fields;
  });

  const cores = processors.filter((fields) => fields.has('processor')).length || os.cpus().length;
  const physicalKeys = new Set<string>();
  const mhzValues: number[] = [];

  for (const fields of processors) {
    const physicalId = fields.get('physical id');
    const coreId = fields.get('core id');
    if (physicalId !== undefined && coreId !== undefined) {
      physicalKeys.add(`${physicalId}:${coreId}`);
    }
    const mhz = Number(fields.get('cpu MHz'));
    if (Number.isFinite(mhz) && mhz > 0) mhzValues.push(mhz);
  }

  const first = processors[0] ?? new Map<string, string>();
  const vendor = first.get('vendor_id') ?? '';
  const rawBrand = first.get('model name') ?? first.get('Processor') ?? os.cpus()[0]?.model ?? 'Unknown';
  const manufacturer = manufacturerFrom(vendor, rawBrand);
  const brand = cleanBrand(manufacturer, rawBrand);
  const osSpeed = (os.cpus()[0]?.speed ?? 0) / 1000;
  const speed = mhzValues.length ? sum(mhzValues) / mhzValues.length / 1000 : osSpeed;
  const speedMax = mhzValues.length ? Math.max(...mhzValues) / 1000 : speed;

  cpuInfoCache = {
    manufacturer,
    brand,
    cores,
    physicalCores: physicalKeys.size || cores,
    speed: round2(speed),
    speedMax: round2(speedMax),
  };

  return cpuInfoCache;
}

function parseMemory(text: string): HardwareMetrics['memory'] {
  if (!text) {
    const total = os.totalmem();
    const free = os.freemem();
    const available = free;

    return {
      total,
      used: Math.max(0, total - available),
      free,
      buffcache: 0,
      available,
      swapTotal: 0,
      swapUsed: 0,
      usagePercentage: total > 0 ? clampPercentage(((total - available) / total) * 100) : 0,
    };
  }

  const values = new Map<string, number>();
  for (const line of text.split('\n')) {
    const match = line.match(/^([A-Za-z_()0-9]+):\s+(\d+)/);
    if (match) values.set(match[1], Number(match[2]) * 1024);
  }

  const total = values.get('MemTotal') ?? os.totalmem();
  const free = values.get('MemFree') ?? os.freemem();
  const buffers = values.get('Buffers') ?? 0;
  const cached = values.get('Cached') ?? 0;
  const slab = values.get('Slab') ?? 0;
  const buffcache = buffers + cached + slab;
  const available = values.get('MemAvailable') ?? free + buffcache;
  const used = Math.max(0, total - available);
  const swapTotal = values.get('SwapTotal') ?? 0;
  const swapFree = values.get('SwapFree') ?? 0;
  const swapUsed = Math.max(0, swapTotal - swapFree);

  return {
    total,
    used,
    free,
    buffcache,
    available,
    swapTotal,
    swapUsed,
    usagePercentage: total > 0 ? clampPercentage((used / total) * 100) : 0,
  };
}

function decodeMountPath(value: string): string {
  return value.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
}

function parseMounts(text: string): { entries: MountEntry[]; overlayRoots: MountEntry[] } {
  const entries: MountEntry[] = [];
  const overlayRoots: MountEntry[] = [];

  for (const line of text.split('\n')) {
    const [rawFs, rawMountpoint, type] = line.trim().split(/\s+/);
    if (!rawFs || !rawMountpoint || !type) continue;

    const fsName = decodeMountPath(rawFs);
    const mountpoint = decodeMountPath(rawMountpoint);

    if (fsName.startsWith('/dev/loop')) continue;
    if (type === 'overlay') {
      if (mountpoint === '/') overlayRoots.push({ fs: fsName, mountpoint, type });
      continue;
    }
    if (IGNORED_FS_TYPES.has(type)) continue;

    entries.push({ fs: fsName, mountpoint, type });
  }

  return { entries, overlayRoots };
}

async function diskFromMount(entry: MountEntry): Promise<HardwareMetrics['disks'][number] | null> {
  try {
    const stats = await fs.statfs(entry.mountpoint);
    const blockSize = Number(stats.bsize);
    const blocks = Number(stats.blocks);
    const freeBlocks = Number(stats.bfree);
    const availableBlocks = Number(stats.bavail);
    const usableFreeBlocks = Number.isFinite(availableBlocks) ? availableBlocks : freeBlocks;

    if (!Number.isFinite(blockSize) || !Number.isFinite(blocks) || blocks <= 0) return null;

    const size = blockSize * blocks;
    const free = blockSize * freeBlocks;
    const used = Math.max(0, size - free);
    const available = Math.max(0, blockSize * usableFreeBlocks);

    // Match df's Use%: used / (used + available for unprivileged users).
    // Using used / size under-reports filesystems with reserved blocks (ext4).
    const percentageBase = used + available;

    return {
      fs: entry.fs,
      type: entry.type,
      size,
      used,
      usePercentage: percentageBase > 0 ? clampPercentage((used / percentageBase) * 100) : 0,
    };
  } catch {
    return null;
  }
}

async function readDisks(text: string): Promise<HardwareMetrics['disks']> {
  const { entries, overlayRoots } = parseMounts(text);
  const disks: HardwareMetrics['disks'] = [];
  const seen = new Set<string>();

  const resolved = await Promise.all(entries.map(async (entry) => {
    if (seen.has(entry.fs)) return null;
    seen.add(entry.fs);
    return diskFromMount(entry);
  }));

  for (const disk of resolved) {
    if (disk) disks.push(disk);
  }

  // In a plain Docker container the only usable filesystem may be the root
  // overlay. Use it as a fallback so the dashboard is never left empty.
  if (disks.length === 0) {
    const seenOverlay = new Set<string>();
    for (const entry of overlayRoots) {
      if (seenOverlay.has(entry.fs)) continue;
      seenOverlay.add(entry.fs);
      const disk = await diskFromMount(entry);
      if (disk) disks.push(disk);
    }
  }

  if (disks.length === 0) {
    const root = await diskFromMount({ fs: 'overlay', mountpoint: '/', type: 'overlay' });
    if (root) disks.push(root);
  }

  return disks.sort((a, b) => b.size - a.size);
}

function parseDiskTotals(text: string): Omit<DiskSnapshot, 'at'> | null {
  let whole: Omit<DiskSnapshot, 'at'> = { sectorsRead: 0, sectorsWritten: 0, reads: 0, writes: 0 };
  let fallback: Omit<DiskSnapshot, 'at'> = { sectorsRead: 0, sectorsWritten: 0, reads: 0, writes: 0 };
  let hasWholeDisk = false;
  let hasAnyDisk = false;

  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 14) continue;

    const name = parts[2];
    if (!name || EXCLUDED_DISK_RE.test(name)) continue;

    const reads = Number(parts[3]) || 0;
    const sectorsRead = Number(parts[5]) || 0;
    const writes = Number(parts[7]) || 0;
    const sectorsWritten = Number(parts[9]) || 0;

    fallback = {
      sectorsRead: fallback.sectorsRead + sectorsRead,
      sectorsWritten: fallback.sectorsWritten + sectorsWritten,
      reads: fallback.reads + reads,
      writes: fallback.writes + writes,
    };
    hasAnyDisk = true;

    if (WHOLE_DISK_RE.test(name)) {
      whole = {
        sectorsRead: whole.sectorsRead + sectorsRead,
        sectorsWritten: whole.sectorsWritten + sectorsWritten,
        reads: whole.reads + reads,
        writes: whole.writes + writes,
      };
      hasWholeDisk = true;
    }
  }

  if (hasWholeDisk) return whole;
  return hasAnyDisk ? fallback : null;
}

function computeDiskIO(text: string, at: number): HardwareMetrics['diskIO'] {
  const totals = parseDiskTotals(text);
  if (!totals) return null;

  const previous = prevDisk;
  prevDisk = { at, ...totals };

  if (!previous) {
    return {
      readSpeed: 0,
      writeSpeed: 0,
      readOps: totals.reads,
      writeOps: totals.writes,
    };
  }

  const elapsed = (at - previous.at) / 1000;
  if (elapsed <= 0) {
    return {
      readSpeed: 0,
      writeSpeed: 0,
      readOps: totals.reads,
      writeOps: totals.writes,
    };
  }

  const readDelta = Math.max(0, totals.sectorsRead - previous.sectorsRead);
  const writeDelta = Math.max(0, totals.sectorsWritten - previous.sectorsWritten);

  return {
    readSpeed: (readDelta * SECTOR_BYTES) / elapsed,
    writeSpeed: (writeDelta * SECTOR_BYTES) / elapsed,
    readOps: totals.reads,
    writeOps: totals.writes,
  };
}

function parseDefaultInterface(routeText: string): string | null {
  let selected: string | null = null;
  let selectedMetric = Number.POSITIVE_INFINITY;

  for (const line of routeText.split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 8) continue;
    if (parts[1] !== '00000000') continue;

    const iface = parts[0];
    const metric = Number(parts[6]);
    const normalizedMetric = Number.isFinite(metric) ? metric : Number.POSITIVE_INFINITY;

    if (normalizedMetric < selectedMetric) {
      selected = iface;
      selectedMetric = normalizedMetric;
    }
  }

  return selected;
}

function parseNetworkInterface(text: string, iface: string | null): { iface: string; rx: number; tx: number } | null {
  let firstNonLoopback: { iface: string; rx: number; tx: number } | null = null;

  for (const line of text.split('\n').slice(2)) {
    const separator = line.indexOf(':');
    if (separator === -1) continue;

    const name = line.slice(0, separator).trim();
    const values = line.slice(separator + 1).trim().split(/\s+/);
    if (!name || values.length < 9) continue;

    const rx = Number(values[0]) || 0;
    const tx = Number(values[8]) || 0;
    const candidate = { iface: name, rx, tx };

    if (iface && name === iface) return candidate;
    if (!iface && name !== 'lo' && !firstNonLoopback) firstNonLoopback = candidate;
  }

  return firstNonLoopback;
}

/**
 * /proc/net/dev is scoped to the network namespace of the process. Inside
 * Docker this is the container's interface (usually eth0), not the host's
 * physical interfaces. Use host networking or a host-level exporter if
 * host-wide traffic is required.
 */
function computeNetwork(text: string, routeText: string, at: number): HardwareMetrics['network'] {
  if (!text) return null;

  const defaultIface = parseDefaultInterface(routeText);
  const stats = parseNetworkInterface(text, defaultIface) ?? parseNetworkInterface(text, null);
  if (!stats) return null;

  const previous = prevNet;
  prevNet = { at, iface: stats.iface, rx: stats.rx, tx: stats.tx };

  let rxSec = 0;
  let txSec = 0;

  if (previous && previous.iface === stats.iface) {
    const elapsed = (at - previous.at) / 1000;
    if (elapsed > 0) {
      rxSec = Math.max(0, stats.rx - previous.rx) / elapsed;
      txSec = Math.max(0, stats.tx - previous.tx) / elapsed;
    }
  }

  return {
    interface: stats.iface,
    rx_sec: rxSec,
    tx_sec: txSec,
    rx_bytes: stats.rx,
    tx_bytes: stats.tx,
  };
}

/**
 * In Docker this returns the container image's OS, not the host distro.
 * The uptime returned in getHardwareMetrics() is the host kernel uptime.
 */
async function getOsInfo(): Promise<OsInfo> {
  if (osInfoCache) return osInfoCache;

  const text = await readOptional(OS_RELEASE);
  if (!text) {
    osInfoCache = { distro: os.type(), release: os.release() };
    return osInfoCache;
  }

  const values = new Map<string, string>();
  for (const line of text.split('\n')) {
    const separator = line.indexOf('=');
    if (separator === -1) continue;
    const value = line.slice(separator + 1).trim().replace(/^["']|["']$/g, '');
    values.set(line.slice(0, separator).trim(), value);
  }

  osInfoCache = {
    distro: values.get('NAME') ?? values.get('ID') ?? os.type(),
    release: values.get('VERSION_ID') ?? values.get('VERSION') ?? os.release(),
  };

  return osInfoCache;
}

function fallbackCpuTimes(): FallbackCpuTime[] {
  return os.cpus().map((cpu) => ({
    user: cpu.times.user,
    nice: cpu.times.nice,
    sys: cpu.times.sys,
    idle: cpu.times.idle,
    irq: cpu.times.irq,
  }));
}

function computeFallbackCpuLoad(at: number): CpuLoad {
  const current = fallbackCpuTimes();
  const previous = prevFallbackCpu;
  prevFallbackCpu = { at, times: current };

  if (!previous || previous.times.length !== current.length) {
    return { load: 0, loadUser: 0, loadSystem: 0 };
  }

  const delta = current.map((time, index) => ({
    user: Math.max(0, time.user - previous.times[index].user),
    nice: Math.max(0, time.nice - previous.times[index].nice),
    sys: Math.max(0, time.sys - previous.times[index].sys),
    idle: Math.max(0, time.idle - previous.times[index].idle),
    irq: Math.max(0, time.irq - previous.times[index].irq),
  }));

  const total = sum(delta.map((time) => time.user + time.nice + time.sys + time.idle + time.irq));
  if (total <= 0) return { load: 0, loadUser: 0, loadSystem: 0 };

  const idle = sum(delta.map((time) => time.idle));
  const user = sum(delta.map((time) => time.user + time.nice));
  const system = sum(delta.map((time) => time.sys + time.irq));

  return {
    load: clampPercentage(((total - idle) / total) * 100),
    loadUser: clampPercentage((user / total) * 100),
    loadSystem: clampPercentage((system / total) * 100),
  };
}

function fallbackMetrics(): HardwareMetrics {
  const cpus = os.cpus();
  const cpuInfo = cpuInfoFromOs(cpus);
  const load = computeFallbackCpuLoad(Date.now());
  const total = os.totalmem();
  const free = os.freemem();
  const available = free;
  const used = Math.max(0, total - available);

  return {
    cpu: { ...cpuInfo, ...load },
    memory: {
      total,
      used,
      free,
      buffcache: 0,
      available,
      swapTotal: 0,
      swapUsed: 0,
      usagePercentage: total > 0 ? clampPercentage((used / total) * 100) : 0,
    },
    disks: [],
    diskIO: null,
    network: null,
    os: {
      platform: process.platform,
      distro: os.type(),
      release: os.release(),
      uptime: os.uptime(),
    },
  };
}

/**
 * Captures the initial CPU/network/disk counters so the first 5 s sample
 * already has a valid delta instead of returning zeros.
 */
export async function primeHardwareSampler(): Promise<void> {
  // Avoid stale deltas if the sampler was paused while no clients were open.
  resetHardwareSampler();

  if (process.platform !== 'linux') {
    prevFallbackCpu = { at: Date.now(), times: fallbackCpuTimes() };
    return;
  }

  const at = Date.now();
  const [statText, diskText, netText, routeText] = await Promise.all([
    readOptional(PROC_STAT),
    readOptional(PROC_DISKSTATS),
    readOptional(PROC_NET_DEV),
    readOptional(PROC_NET_ROUTE),
  ]);

  const cpuTimes = parseCpuTimes(statText);
  if (cpuTimes) prevCpu = { at, times: cpuTimes };

  const diskTotals = parseDiskTotals(diskText);
  if (diskTotals) prevDisk = { at, ...diskTotals };

  const defaultIface = parseDefaultInterface(routeText);
  const network = parseNetworkInterface(netText, defaultIface) ?? parseNetworkInterface(netText, null);
  if (network) prevNet = { at, ...network };
}

export function resetHardwareSampler(): void {
  prevCpu = null;
  prevDisk = null;
  prevNet = null;
  prevFallbackCpu = null;
}

export async function getHardwareMetrics(): Promise<HardwareMetrics> {
  if (process.platform !== 'linux') return fallbackMetrics();

  const at = Date.now();
  const [statText, memText, mountText, diskText, netText, routeText, cpuInfo, osInfo] = await Promise.all([
    readOptional(PROC_STAT),
    readOptional(PROC_MEMINFO),
    readOptional(PROC_MOUNTS),
    readOptional(PROC_DISKSTATS),
    readOptional(PROC_NET_DEV),
    readOptional(PROC_NET_ROUTE),
    getCpuInfo(),
    getOsInfo(),
  ]);

  const cpuLoad = computeCpuLoad(statText, at);
  const memory = parseMemory(memText);
  const disks = await readDisks(mountText);
  const diskIO = computeDiskIO(diskText, at);
  const network = computeNetwork(netText, routeText, at);

  return {
    cpu: { ...cpuInfo, ...cpuLoad },
    memory,
    disks,
    diskIO,
    network,
    os: {
      platform: process.platform,
      distro: osInfo.distro,
      release: osInfo.release,
      uptime: os.uptime(),
    },
  };
}
