import { memo, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  Boxes,
  ChevronDown,
  ChevronRight,
  Cpu,
  HardDrive,
  MemoryStick,
  Network,
  RefreshCw,
} from 'lucide-react';
import type {
  ContainerMetric,
  ProjectMetric,
  StorageContainerMetric,
  StorageProjectMetric,
} from '@vps-metrics/shared';
import { useProjects } from '../hooks/useProjects';
import { useProjectsStorage } from '../hooks/useProjectsStorage';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatRate(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B/s';
  return `${formatBytes(bytes)}/s`;
}

function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function formatUpdated(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function cpuTone(value: number): string {
  if (value >= 80) return 'var(--c-alert)';
  if (value >= 50) return 'var(--warning)';
  return 'var(--c-cpu)';
}

function memoryTone(percent: number): string {
  if (percent >= 90) return 'var(--c-alert)';
  if (percent >= 75) return 'var(--warning)';
  return 'var(--c-mem)';
}

function shortContainerName(name: string): string {
  return name.length > 18 ? `${name.slice(0, 12)}…` : name;
}

function MiniBar({ value, color }: { value: number; color: string }) {
  return (
    <div className="projects-mini-bar" aria-hidden="true">
      <span style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: color }} />
    </div>
  );
}

function Unavailable({ reason }: { reason: string }) {
  return <span className="projects-muted" title={reason}>—</span>;
}

function ContainerRow({
  container,
  cpuCores,
  hostMemoryTotal,
}: {
  container: ContainerMetric;
  cpuCores: number;
  hostMemoryTotal: number;
}) {
  const cpuColor = cpuTone(container.cpuPercent);
  const memColor = memoryTone(container.memoryPercent);
  const hostCpuPercent = container.cpuPercent / Math.max(1, cpuCores);
  const hostMemoryPercent = hostMemoryTotal > 0 ? (container.memoryUsed / hostMemoryTotal) * 100 : 0;
  const memoryBarPercent = container.memoryLimit > 0 ? container.memoryPercent : hostMemoryPercent;
  const showMemoryBar = container.memoryLimit > 0 || hostMemoryTotal > 0;
  const available = container.statsAvailable;
  const displayName = container.service || container.name;
  const nameDetail = container.name && container.name !== displayName ? shortContainerName(container.name) : '';
  const subtitle = [nameDetail, container.image].filter(Boolean).join(' · ');

  return (
    <tr className="project-container-row">
      <td>
        <div className="projects-container-name" title={container.name}>{displayName}</div>
        <div className="projects-container-meta" title={container.name}>{subtitle}</div>
      </td>
      <td>
        {available ? (
          <>
            <span className="projects-value" style={{ color: cpuColor }}>{formatPercent(container.cpuPercent)}</span>
            <span className="projects-host-pct">{formatPercent(hostCpuPercent)} host</span>
            <MiniBar value={hostCpuPercent} color={cpuColor} />
          </>
        ) : <Unavailable reason="Container stats are not available" />}
      </td>
      <td>
        {available ? (
          <>
            <span className="projects-value" style={{ color: memColor }}>{formatBytes(container.memoryUsed)}</span>
            {container.memoryLimit > 0 && (
              <span className="projects-subvalue"> / {formatBytes(container.memoryLimit)}</span>
            )}
            {container.memoryLimit > 0 && (
              <span className="projects-host-pct">{formatPercent(container.memoryPercent)} of limit</span>
            )}
            {container.memoryLimit <= 0 && hostMemoryTotal > 0 && (
              <span className="projects-host-pct">{formatPercent(hostMemoryPercent)} host</span>
            )}
            {showMemoryBar && <MiniBar value={memoryBarPercent} color={memColor} />}
          </>
        ) : <Unavailable reason="Container stats are not available" />}
      </td>
      <td>
        {available && container.networkAvailable ? (
          <div className="projects-inline-metric">
            <span style={{ color: 'var(--c-net)' }}>↓ {formatRate(container.networkRxRate)}</span>
            <span style={{ color: 'var(--c-cpu)' }}>↑ {formatRate(container.networkTxRate)}</span>
          </div>
        ) : (
          <Unavailable reason="Docker did not expose network stats for this container" />
        )}
      </td>
      <td>
        {available && container.blockIoAvailable ? (
          <div className="projects-inline-metric">
            <span style={{ color: 'var(--c-net)' }}>R {formatRate(container.blockReadRate)}</span>
            <span style={{ color: 'var(--c-mem)' }}>W {formatRate(container.blockWriteRate)}</span>
          </div>
        ) : (
          <Unavailable reason="Docker/cgroup did not expose block I/O on this host" />
        )}
      </td>
      <td>
        <span className="info-pill">{container.state}</span>
        <div className="projects-container-meta">{container.status}</div>
      </td>
    </tr>
  );
}

function ProjectGroup({
  project,
  cpuCores,
  hostMemoryTotal,
  expanded,
  onToggle,
}: {
  project: ProjectMetric;
  cpuCores: number;
  hostMemoryTotal: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const hostCpuPercent = project.cpuPercent / Math.max(1, cpuCores);
  const hostMemoryPercent = hostMemoryTotal > 0 ? (project.memoryUsed / hostMemoryTotal) * 100 : 0;
  const hasHostMemory = hostMemoryTotal > 0;

  return (
    <>
      <tr className="project-group-row">
        <td>
          <button
            type="button"
            className="projects-project-toggle"
            onClick={onToggle}
            aria-expanded={expanded}
            title={expanded ? 'Collapse containers' : 'Expand containers'}
          >
            {expanded ? <ChevronDown size={14} className="projects-caret" /> : <ChevronRight size={14} className="projects-caret" />}
            <span className="projects-project-name">{project.name}</span>
            <span className="projects-count">{project.containerCount} container{project.containerCount === 1 ? '' : 's'}</span>
          </button>
        </td>
        <td>
          <span className="projects-value" style={{ color: cpuTone(hostCpuPercent) }}>{formatPercent(project.cpuPercent)}</span>
          <span className="projects-host-pct">{formatPercent(hostCpuPercent)} host</span>
        </td>
        <td>
          <span className="projects-value" style={{ color: 'var(--c-mem)' }}>{formatBytes(project.memoryUsed)}</span>
          {project.memoryLimit > 0 && (
            <span className="projects-subvalue"> / {formatBytes(project.memoryLimit)}</span>
          )}
          {hasHostMemory && <span className="projects-host-pct">{formatPercent(hostMemoryPercent)} host</span>}
        </td>
        <td>
          {project.networkAvailable ? (
            <div className="projects-inline-metric">
              <span style={{ color: 'var(--c-net)' }}>↓ {formatRate(project.networkRxRate)}</span>
              <span style={{ color: 'var(--c-cpu)' }}>↑ {formatRate(project.networkTxRate)}</span>
            </div>
          ) : (
            <Unavailable reason="Docker did not expose network stats for this project" />
          )}
        </td>
        <td>
          {project.blockIoAvailable ? (
            <div className="projects-inline-metric">
              <span style={{ color: 'var(--c-net)' }}>R {formatRate(project.blockReadRate)}</span>
              <span style={{ color: 'var(--c-mem)' }}>W {formatRate(project.blockWriteRate)}</span>
            </div>
          ) : (
            <Unavailable reason="Docker/cgroup did not expose block I/O on this host" />
          )}
        </td>
        <td>
          <span className="projects-muted">—</span>
        </td>
      </tr>
      {expanded && project.containers.map((container) => (
        <ContainerRow
          key={container.id}
          container={container}
          cpuCores={cpuCores}
          hostMemoryTotal={hostMemoryTotal}
        />
      ))}
    </>
  );
}

function StorageContainerRow({ container }: { container: StorageContainerMetric }) {
  const displayName = container.service || container.name;
  const nameDetail = container.name && container.name !== displayName ? shortContainerName(container.name) : '';
  const subtitle = [nameDetail, container.image].filter(Boolean).join(' · ');
  const notes = [
    container.state,
    container.bindMountCount > 0 ? `${container.bindMountCount} bind mount${container.bindMountCount === 1 ? '' : 's'} not measured` : '',
  ].filter(Boolean).join(' · ');

  return (
    <tr className="project-container-row">
      <td>
        <div className="projects-container-name" title={container.name}>{displayName}</div>
        <div className="projects-container-meta" title={container.name}>{subtitle}</div>
      </td>
      <td><span className="projects-value">{formatBytes(container.writableLayerBytes)}</span></td>
      <td><span className="projects-value">{formatBytes(container.volumeBytes)}</span></td>
      <td><span className="projects-value" style={{ color: 'var(--c-disk)' }}>{formatBytes(container.totalBytes)}</span></td>
      <td><div className="projects-container-meta">{notes}</div></td>
    </tr>
  );
}

function StorageProjectGroup({
  project,
  expanded,
  onToggle,
}: {
  project: StorageProjectMetric;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className="project-group-row">
        <td>
          <button
            type="button"
            className="projects-project-toggle"
            onClick={onToggle}
            aria-expanded={expanded}
            title={expanded ? 'Collapse storage details' : 'Expand storage details'}
          >
            {expanded ? <ChevronDown size={14} className="projects-caret" /> : <ChevronRight size={14} className="projects-caret" />}
            <span className="projects-project-name">{project.name}</span>
            <span className="projects-count">{project.containerCount} container{project.containerCount === 1 ? '' : 's'}</span>
          </button>
        </td>
        <td><span className="projects-value">{formatBytes(project.writableLayerBytes)}</span></td>
        <td><span className="projects-value">{formatBytes(project.volumeBytes)}</span></td>
        <td><span className="projects-value" style={{ color: 'var(--c-disk)' }}>{formatBytes(project.totalBytes)}</span></td>
        <td>
          <div className="projects-container-meta">
            {project.bindMountCount > 0
              ? `${project.bindMountCount} bind mount${project.bindMountCount === 1 ? '' : 's'} not measured`
              : 'Writable + volumes'}
          </div>
        </td>
      </tr>
      {expanded && project.containers.map((container) => (
        <StorageContainerRow key={container.id} container={container} />
      ))}
    </>
  );
}

function EmptyState({
  tone,
  title,
  message,
}: {
  tone: 'info' | 'warning';
  title: string;
  message: string;
}) {
  return (
    <div className={`projects-empty projects-empty-${tone}`}>
      <AlertTriangle size={18} />
      <div>
        <div className="projects-empty-title">{title}</div>
        <div className="projects-empty-message">{message}</div>
      </div>
    </div>
  );
}

export default memo(function ProjectsWidget() {
  const { snapshot, loading, connected, refresh } = useProjects();
  const {
    snapshot: storageSnapshot,
    loading: storageLoading,
    connected: storageConnected,
    measure: measureStorage,
  } = useProjectsStorage();
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set());

  const projects = snapshot?.projects ?? [];
  const containerCount = projects.reduce((total, project) => total + project.containerCount, 0);
  const totalCpu = projects.reduce((total, project) => total + project.cpuPercent, 0);
  const totalMemory = projects.reduce((total, project) => total + project.memoryUsed, 0);
  const cpuCores = Math.max(1, snapshot?.cpuCores ?? 1);
  const hostMemoryTotal = snapshot?.hostMemoryTotal ?? 0;
  const hostCpuPercent = totalCpu / cpuCores;
  const hostMemoryPercent = hostMemoryTotal > 0 ? (totalMemory / hostMemoryTotal) * 100 : 0;
  const allExpanded = projects.length > 0 && projects.every((project) => expandedProjects.has(project.name));

  const toggleProject = (name: string) => {
    setExpandedProjects((previous) => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const toggleAll = () => {
    setExpandedProjects(allExpanded ? new Set() : new Set(projects.map((project) => project.name)));
  };

  const refreshButton = (
    <button
      type="button"
      className="projects-refresh"
      onClick={refresh}
      disabled={!connected || loading || snapshot?.enabled === false}
      title="Refresh Docker projects"
      aria-label="Refresh Docker projects"
    >
      <RefreshCw size={15} className={loading ? 'projects-spin' : undefined} />
    </button>
  );

  return (
    <div className="detail-view">
      <div
        className="detail-header"
        style={{ '--detail-color': 'var(--c-disk)', '--detail-dim': 'var(--c-disk-dim)' } as CSSProperties}
      >
        <div className="detail-header-left">
          <div className="detail-header-icon"><Boxes size={18} /></div>
          <div>
            <div className="detail-header-title">Docker Projects</div>
            <div className="detail-header-subtitle">
              Live container usage · click a project to expand
            </div>
          </div>
        </div>
        <div className="projects-header-actions">
          {snapshot?.stale && <span className="info-pill" style={{ color: 'var(--warning)' }}>stale</span>}
          <span className="projects-updated">
            {snapshot ? `Updated ${formatUpdated(snapshot.timestamp)}` : 'Waiting for data'}
          </span>
          {refreshButton}
        </div>
      </div>

      {!snapshot && loading && (
        <div className="projects-loading">
          <RefreshCw size={18} className="projects-spin" />
          <span>{connected ? 'Loading Docker projects…' : 'Connecting to server…'}</span>
        </div>
      )}

      {snapshot?.enabled === false && (
        <EmptyState
          tone="info"
          title="Docker metrics are disabled"
          message={snapshot.error ?? 'Mount the Docker socket to enable Docker Projects.'}
        />
      )}

      {snapshot?.enabled !== false && snapshot?.available === false && projects.length === 0 && (
        <EmptyState
          tone="warning"
          title="Docker metrics unavailable"
          message={snapshot.error ?? 'Could not reach the Docker API.'}
        />
      )}

      {snapshot?.enabled !== false && snapshot?.error && projects.length > 0 && (
        <div className="projects-warning">
          <AlertTriangle size={16} />
          <span>
            {snapshot.error}
            {!snapshot.available ? ' Showing the last known snapshot.' : ''}
          </span>
        </div>
      )}

      {(snapshot?.available || projects.length > 0) && (
        <>
          <div className="detail-stat-row">
            <div className="detail-stat">
              <div className="detail-stat-label">Projects</div>
              <div className="detail-stat-value">{projects.length}</div>
            </div>
            <div className="detail-stat">
              <div className="detail-stat-label">Containers</div>
              <div className="detail-stat-value">{containerCount}</div>
            </div>
            <div className="detail-stat">
              <div className="detail-stat-label">CPU total</div>
              <div className="detail-stat-value" style={{ color: cpuTone(hostCpuPercent) }}>{formatPercent(totalCpu)}</div>
              <div className="projects-host-pct">{formatPercent(hostCpuPercent)} host</div>
            </div>
            <div className="detail-stat">
              <div className="detail-stat-label">Memory total</div>
              <div className="detail-stat-value" style={{ color: 'var(--c-mem)' }}>{formatBytes(totalMemory)}</div>
              {hostMemoryTotal > 0 && (
                <div className="projects-host-pct">{formatPercent(hostMemoryPercent)} host</div>
              )}
            </div>
          </div>

          <div className="detail-section">
            <div className="detail-section-title projects-section-title">
              <span>Projects</span>
              <div className="projects-section-controls">
                <span className="projects-note">
                  CPU: 100% = 1 core · gray = host share · network includes container-to-container traffic
                </span>
                {projects.length > 0 && (
                  <button type="button" className="projects-expand-all" onClick={toggleAll}>
                    {allExpanded ? 'Collapse all' : 'Expand all'}
                  </button>
                )}
              </div>
            </div>

            {projects.length === 0 ? (
              <div className="projects-no-data">No running Docker containers found.</div>
            ) : (
              <div className="projects-table-wrap">
                <table className="projects-table">
                  <thead>
                    <tr>
                      <th>Project / Container</th>
                      <th><Cpu size={12} /> CPU</th>
                      <th><MemoryStick size={12} /> Memory</th>
                      <th><Network size={12} /> Network</th>
                      <th><HardDrive size={12} /> Disk I/O</th>
                      <th>State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.map((project) => (
                      <ProjectGroup
                        key={project.name}
                        project={project}
                        cpuCores={cpuCores}
                        hostMemoryTotal={hostMemoryTotal}
                        expanded={expandedProjects.has(project.name)}
                        onToggle={() => toggleProject(project.name)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="projects-footer-note">
            Only running containers are shown. Click a project to expand its containers. “—” means Docker/cgroup did not expose that metric. Collection pauses when this tab is not visible.
          </div>

          <div className="detail-section projects-storage-section">
            <div className="detail-section-title projects-section-title">
              <span>Storage usage</span>
              <div className="projects-section-controls">
                {storageSnapshot?.stale && (
                  <span className="info-pill" style={{ color: 'var(--warning)' }}>stale</span>
                )}
                <span className="projects-note">
                  {storageSnapshot
                    ? `Measured ${formatUpdated(storageSnapshot.timestamp)}`
                    : 'Manual measurement only'}
                </span>
                <button
                  type="button"
                  className="projects-storage-button"
                  onClick={measureStorage}
                  disabled={!storageConnected || storageLoading}
                >
                  {storageLoading
                    ? <RefreshCw size={14} className="projects-spin" />
                    : <HardDrive size={14} />}
                  {storageLoading ? 'Measuring…' : storageSnapshot ? 'Measure again' : 'Measure storage'}
                </button>
              </div>
            </div>

            {!storageSnapshot && !storageLoading && (
              <div className="projects-storage-info">
                Storage is measured only when you click. It reads Docker disk usage and can take several seconds. It does not run automatically.
              </div>
            )}

            {storageLoading && !storageSnapshot && (
              <div className="projects-storage-loading">
                <RefreshCw size={16} className="projects-spin" />
                <span>Measuring Docker disk usage… this can take a few seconds.</span>
              </div>
            )}

            {storageSnapshot?.error && storageSnapshot.projects.length === 0 && !storageLoading && (
              <EmptyState
                tone="warning"
                title="Storage measurement failed"
                message={storageSnapshot.error}
              />
            )}

            {storageSnapshot?.error && storageSnapshot.projects.length > 0 && (
              <div className="projects-warning">
                <AlertTriangle size={16} />
                <span>
                  {storageSnapshot.error}
                  {!storageSnapshot.available ? ' Showing the last measurement.' : ''}
                </span>
              </div>
            )}

            {storageSnapshot && (storageSnapshot.available || storageSnapshot.projects.length > 0) && (
              <>
                <div className="detail-stat-row projects-storage-summary">
                  <div className="detail-stat">
                    <div className="detail-stat-label">Docker layers</div>
                    <div className="detail-stat-value">{formatBytes(storageSnapshot.docker.layersBytes)}</div>
                  </div>
                  <div className="detail-stat">
                    <div className="detail-stat-label">Build cache</div>
                    <div className="detail-stat-value">{formatBytes(storageSnapshot.docker.buildCacheBytes)}</div>
                  </div>
                  <div className="detail-stat">
                    <div className="detail-stat-label">Volumes</div>
                    <div className="detail-stat-value">{formatBytes(storageSnapshot.docker.volumesBytes)}</div>
                  </div>
                  <div className="detail-stat">
                    <div className="detail-stat-label">Containers RW</div>
                    <div className="detail-stat-value">{formatBytes(storageSnapshot.docker.containersWritableBytes)}</div>
                  </div>
                </div>

                {storageSnapshot.projects.length === 0 ? (
                  <div className="projects-no-data">No containers or volumes found in Docker.</div>
                ) : (
                  <div className="projects-table-wrap">
                    <table className="projects-table projects-storage-table">
                      <thead>
                        <tr>
                          <th>Project / Container</th>
                          <th>Writable layer</th>
                          <th>Volumes</th>
                          <th>Total</th>
                          <th>Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {storageSnapshot.projects.map((project) => (
                          <StorageProjectGroup
                            key={project.name}
                            project={project}
                            expanded={expandedProjects.has(project.name)}
                            onToggle={() => toggleProject(project.name)}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="projects-storage-note">
                  Includes stopped containers. Bind mounts are not measured. Shared volumes are counted once per project.
                </div>
              </>
            )}

            {storageLoading && storageSnapshot && (
              <div className="projects-storage-refreshing">
                <RefreshCw size={13} className="projects-spin" /> Measuring storage again…
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
});
