import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { PageHeader, StatusDot } from '../components/Shell';
import { Button, EmptyState, Skeleton, useConfirm } from '../components/ui';
import { useConnections, useFleet } from '../hooks/useData';
import type { ConnectionKind, MachineConfig } from '../types';
import { timeAgo } from '../util';
import { PROFILE_LABEL } from './MachinePage';

const KIND_LABEL: Record<ConnectionKind, string> = { opcua: 'OPC UA', modbus: 'Modbus TCP', iotcore: 'ifm IoT Core' };

export function MachinesPage() {
  const nav = useNavigate();
  const confirm = useConfirm();
  const { machines: fleet, reload: reloadFleet } = useFleet();
  const { connections, reload: reloadConnections } = useConnections();
  const [machines, setMachines] = useState<MachineConfig[] | null>(null);
  const [tests, setTests] = useState<Record<number, { ok: boolean; text: string } | 'busy'>>({});
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api
      .machines()
      .then(setMachines)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  const toggle = async (m: MachineConfig) => {
    try {
      await api.updateMachine(m.id, { enabled: !m.enabled });
      await load();
      reloadFleet();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const testConn = async (id: number) => {
    const c = connections?.find((x) => x.id === id);
    if (!c) return;
    setTests((t) => ({ ...t, [id]: 'busy' }));
    try {
      const r = await api.testConnection({ kind: c.kind, config: c.config });
      setTests((t) => ({ ...t, [id]: { ok: r.ok, text: r.ok ? 'reachable' : (r.error ?? 'failed') } }));
    } catch (e) {
      setTests((t) => ({ ...t, [id]: { ok: false, text: (e as Error).message } }));
    }
  };

  const deleteConn = async (id: number, name: string) => {
    if (!(await confirm({ title: `Delete connection ${name}?`, body: 'Only possible when no machine uses it.', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api.deleteConnection(id);
      reloadConnections();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const status = (id: number) => fleet?.find((f) => f.id === id);

  return (
    <>
      <PageHeader
        title="Machines"
        subtitle="Add machines, edit their sensors and manage the connections they are read through"
        actions={
          <Link to="/machines/new" className="btn btn-primary btn-md admin-only">
            + Add machine
          </Link>
        }
      />
      {error && <div className="banner banner-error">✕ {error}</div>}

      <section className="card table-card">
        <div className="table-wrap">
          {!machines ? (
            <div className="pad">
              <Skeleton height={120} />
            </div>
          ) : machines.length === 0 ? (
            <EmptyState title="No machines yet" action={<Link to="/machines/new" className="btn btn-primary btn-md">Add your first machine</Link>} />
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Machine</th>
                  <th>Type</th>
                  <th>Connection</th>
                  <th className="num">Sensors</th>
                  <th>Status</th>
                  <th>Model</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {machines.map((m) => {
                  const f = status(m.id);
                  const conn = connections?.find((c) => c.id === m.connectionId);
                  return (
                    <tr key={m.id} className={m.enabled ? '' : 'st-resolved'}>
                      <td>
                        <Link to={`/machines/${m.id}`}>{m.name}</Link>
                        <div className="muted small">{m.location ?? ''}</div>
                      </td>
                      <td>
                        {PROFILE_LABEL[m.profile] ?? m.profile}
                        {m.simulated && <span className="muted small"> · simulated</span>}
                      </td>
                      <td>
                        {conn ? conn.name : '—'}
                        {conn && <div className="muted small">{KIND_LABEL[conn.kind]}</div>}
                      </td>
                      <td className="num">{m.sensors.length}</td>
                      <td className="nowrap">
                        {!m.enabled ? (
                          'Disabled'
                        ) : f ? (
                          <span className="status-cell">
                            <StatusDot m={f} /> {f.available ? `seen ${timeAgo(f.latestReading?.ts)}` : 'not reachable'}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>{!m.enabled ? '—' : f?.modelStatus === 'ready' ? '✓ scoring' : f?.modelStatus === 'untrained' ? '… learning' : '—'}</td>
                      <td>
                        <div className="row-actions admin-only">
                          <Button size="sm" onClick={() => nav(`/machines/${m.id}/edit`)}>
                            Edit
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => toggle(m)}>
                            {m.enabled ? 'Disable' : 'Enable'}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section className="card">
        <div className="section-bar">
          <h2 className="section-title">Connections</h2>
          <span className="muted small">Created from the add-machine wizard; one connection can serve many machines</span>
        </div>
        {!connections ? (
          <Skeleton height={60} />
        ) : connections.length === 0 ? (
          <div className="muted small">No connections yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Protocol</th>
                  <th>Address</th>
                  <th className="num">Machines</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {connections.map((c) => {
                  const t = tests[c.id];
                  return (
                    <tr key={c.id}>
                      <td>{c.name}</td>
                      <td>{KIND_LABEL[c.kind]}</td>
                      <td className="mono">{c.address}</td>
                      <td className="num">{c.machines ?? 0}</td>
                      <td>
                        <div className="row-actions">
                          {t && t !== 'busy' && <span className={`small ${t.ok ? 'ok' : 'error'}`}>{t.ok ? '✓' : '✕'} {t.text}</span>}
                          <Button size="sm" disabled={t === 'busy'} onClick={() => testConn(c.id)}>
                            {t === 'busy' ? 'Testing…' : 'Test'}
                          </Button>
                          <Button size="sm" variant="ghost" disabled={(c.machines ?? 0) > 0} onClick={() => deleteConn(c.id, c.name)}>
                            Delete
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
