import { useNavigate } from 'react-router-dom';
import { RadialGauge, Sparkline } from '../components/Gauges';
import { SEVERITY } from '../components/Alerts';
import { useFleet } from '../hooks/useData';
import type { FleetMachine } from '../types';
import { MODE_BADGE } from './MachinePage';

function sortKey(m: FleetMachine): number {
  if (!m.available) return 1000; // unavailable machines last
  return m.latestHealth?.healthPct ?? 500; // unscored after scored ones
}

export function FleetPage() {
  const { machines, sparks, error } = useFleet();
  const nav = useNavigate();
  const sorted = machines ? [...machines].sort((a, b) => sortKey(a) - sortKey(b)) : null;
  const open = machines?.reduce((n, m) => n + m.activeAlerts, 0) ?? 0;

  return (
    <>
      <header className="header">
        <div>
          <h1>Fleet</h1>
          <div className="muted">
            {machines ? `${machines.length} machines · ${open} open alert${open === 1 ? '' : 's'} · worst health first` : 'Loading…'}
          </div>
        </div>
      </header>
      {error && <div className="error">✕ {error}</div>}
      <section className="fleet-grid">
        {sorted?.map((m) => {
          const badge = m.mode ? MODE_BADGE[m.mode] : undefined;
          const h = m.latestHealth;
          return (
            <button
              key={m.id}
              className={`card fleet-card ${m.available ? '' : 'is-unavailable'}`}
              onClick={() => nav(`/machines/${m.id}`)}
              aria-label={`${m.name}: open machine page`}
            >
              <div className="fleet-card-head">
                <div>
                  <div className="fleet-name">{m.name}</div>
                  <div className="muted small">{m.location ?? '—'}</div>
                </div>
                <div className="badges">
                  {!m.available ? (
                    <span className="badge">Unavailable</span>
                  ) : (
                    badge && (
                      <span className={`badge ${badge.cls}`}>
                        {badge.icon} {badge.label}
                      </span>
                    )
                  )}
                  {m.activeAlerts > 0 && m.highestSeverity && (
                    <span className={`badge sev-${m.highestSeverity}`} title={`${m.activeAlerts} open alert(s)`}>
                      {SEVERITY[m.highestSeverity].icon} {m.activeAlerts} alert{m.activeAlerts === 1 ? '' : 's'}
                    </span>
                  )}
                </div>
              </div>
              <div className="fleet-card-body">
                <RadialGauge value={m.available ? h?.healthPct : null} size={104} />
                <div className="fleet-kpis">
                  <div>
                    <div className="kpi-label">Failure risk</div>
                    <div className="kpi-value">
                      {h?.failureRisk == null || !m.available ? '—' : Math.round(h.failureRisk)}
                      <span className="kpi-unit">%</span>
                    </div>
                  </div>
                  <div>
                    <div className="kpi-label">AI early warning</div>
                    <div className="kpi-small">{h?.earlyWarning == null ? '—' : h.earlyWarning ? '▲ Active' : '✓ None'}</div>
                  </div>
                </div>
              </div>
              <div className="fleet-spark">
                <div className="kpi-label">Health, last 10 min</div>
                <Sparkline points={sparks[m.id] ?? []} />
              </div>
            </button>
          );
        })}
      </section>
    </>
  );
}
