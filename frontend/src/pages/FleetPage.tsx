import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import type { FleetMachine } from '../types';
import { MODE_BADGE } from './MachinePage';

/** Simple fleet list (replaced by the card grid in WS5). */
export function FleetPage() {
  const [machines, setMachines] = useState<FleetMachine[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      api
        .fleet()
        .then((m) => {
          setMachines(m);
          setError(null);
        })
        .catch((e: Error) => setError(e.message));
    load();
    const t = window.setInterval(load, 5000);
    return () => window.clearInterval(t);
  }, []);

  return (
    <>
      <header className="header">
        <div>
          <h1>Fleet</h1>
          <div className="muted">{machines ? `${machines.length} machines` : 'Loading…'}</div>
        </div>
      </header>
      {error && <div className="error">✕ {error}</div>}
      <div className="card">
        {machines?.map((m) => {
          const badge = m.mode ? MODE_BADGE[m.mode] : undefined;
          return (
            <div key={m.id} className="fleet-row">
              <Link to={`/machines/${m.id}`}>{m.name}</Link>
              <span className="muted">{m.location}</span>
              {m.available ? badge && <span className={`badge ${badge.cls}`}>{badge.icon} {badge.label}</span> : <span className="badge">Unavailable</span>}
            </div>
          );
        })}
      </div>
    </>
  );
}
