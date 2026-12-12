import { memo, type CSSProperties } from 'react';
import {
  AlertTriangle,
  Boxes,
  Cpu,
  HardDrive,
  MemoryStick,
  Network,
  RefreshCw,
} from 'lucide-react';
import type { ContainerMetric, ProjectMetric } from '@vps-metrics/shared';
import { useProjects } from '../hooks/useProjects';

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

function MiniBar({ value, color }: { value: number; color: string }) {
  return (
    <div className="projects-mini-bar" aria-hidden="true">
      <span style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: color }} />
    </div>
  );
}

function ContainerRow({ container }: { container: ContainerMetric }) {
  const cpuColor = cpuTone(container.cpuPercent);
  const memColor = memoryTone(container.memoryPercent);
  const available = container.statsAvailable;

  return (
    <tr className="project-container-row">
      <td>
        <div className="projects-container-name">{container.name}</div>
        <div className="projects-container-meta">
          {container.service}
          {container.image ? ` · ${container.image}` : ''}
        </div>
      </td>
      <td>
        {available ? (
          <>
            <span className="projects-value" style={{ color: cpuColor }}>{formatPercent(container.cpuPercent)}</span>
            <MiniBar value={container.cpuPercent} color={cpuColor} />
          </>
        ) : <span className="projects-muted">—</span>}
      </td>
      <td>
        {available ? (
          <>
            <span className="projects-value" style={{ color: memColor }}>{formatBytes(container.memoryUsed)}</span>
            {container.memoryLimit > 0 && (
              <span className="projects-subvalue"> / {formatBytes(container.memoryLimit)}</span>
            )}
            {container.memoryLimit > 0 && <MiniBar value={container.memoryPercent} color={memColor} />}
          </>
        ) : <span className="projects-muted">—</span>}
      </td>
      <td>
        {available ? (
          <div className="projects-inline-metric">
            <span style={{ color: 'var(--c-net)' }}>↓ {formatRate(container.networkRxRate)}</span>
            <span style={{ color: 'var(--c-cpu)' }}>↑ {formatRate(container.networkTxRate)}</span>
          </div>
        ) : <span className="projects-muted">—</span>}
      </td>
      <td>
        {available ? (
          <div className="projects-inline-metric">
            <span style={{ color: 'var(--c-net)' }}>R {formatRate(container.blockReadRate)}</span>
            <span style={{ color: 'var(--c-mem)' }}>W {formatRate(container.blockWriteRate)}</span>
          </div>
        ) : <span className="projects-muted">—</span>}
      </td>
      <td>
        <span className="info-pill">{container.state}</span>
        <div className="projects-container-meta">{container.status}</div>
      </td>
    </tr>
  );
}

function ProjectGroup({ project, cpuCores }: { project: ProjectMetric; cpuCores: number }) {
  const hostCpuPercent = project.cpuPercent / Math.max(1, cpuCores);

  return (
    <>
      <tr className="project-group-row">
        <td>
          <span className="projects-project-name">{project.name}</span>
          <span className="projects-count">{project.containerCount} container{project.containerCount === 1 ? '' : 's'}</span>
        </td>
        <td>
          <span className="projects-value" style={{ color: cpuTone(hostCpuPercent) }}>{formatPercent(project.cpuPercent)}</span>
        </td>
        <td>
          <span className="projects-value" style={{ color: 'var(--c-mem)' }}>{formatBytes(project.memoryUsed)}</span>
          {project.memoryLimit > 0 && (
            <span className="projects-subvalue"> / {formatBytes(project.memoryLimit)}</span>
          )}
        </td>
        <td>
          <div className="projects-inline-metric">
            <span style={{ color: 'var(--c-net)' }}>↓ {formatRate(project.networkRxRate)}</span>
            <span style={{ color: 'var(--c-cpu)' }}>↑ {formatRate(project.networkTxRate)}</span>
          </div>
        </td>
        <td>
          <div className="projects-inline-metric">
            <span style={{ color: 'var(--c-net)' }}>R {formatRate(project.blockReadRate)}</span>
            <span style={{ color: 'var(--c-mem)' }}>W {formatRate(project.blockWriteRate)}</span>
          </div>
        </td>
        <td />
      </tr>
      {project.containers.map((container) => (
        <ContainerRow key={container.id} container={container} />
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

  const projects = snapshot?.projects ?? [];
  const containerCount = projects.reduce((total, project) => total + project.containerCount, 0);
  const totalCpu = projects.reduce((total, project) => total + project.cpuPercent, 0);
  const totalMemory = projects.reduce((total, project) => total + project.memoryUsed, 0);
  const cpuCores = Math.max(1, snapshot?.cpuCores ?? 1);
  const hostCpuPercent = totalCpu / cpuCores;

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
              Live container usage · collected on demand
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
          message="Set DOCKER_METRICS_ENABLED=true and configure DOCKER_HOST. The rest of the dashboard keeps working without Docker access."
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
            </div>
            <div className="detail-stat">
              <div className="detail-stat-label">Memory total</div>
              <div className="detail-stat-value" style={{ color: 'var(--c-mem)' }}>{formatBytes(totalMemory)}</div>
            </div>
          </div>

          <div className="detail-section">
            <div className="detail-section-title" style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem' }}>
              <span>Projects</span>
              <span style={{ color: 'var(--text-muted)', fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>
                CPU: 100% = 1 core ({cpuCores} cores) · network and disk values are current rates
              </span>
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
                      <ProjectGroup key={project.name} project={project} cpuCores={cpuCores} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="projects-footer-note">
            Only running containers are shown. Collection is paused automatically when this tab is not visible.
          </div>
        </>
      )}
    </div>
  );
});
