import { BrowserRouter, NavLink, Route, Routes } from 'react-router-dom';
import { ToastHost } from './components/Alerts';
import { useAlerts, useMachineNames } from './hooks/useData';
import { AlertsPage } from './pages/AlertsPage';
import { FleetPage } from './pages/FleetPage';
import { MachinePage } from './pages/MachinePage';

function Bell() {
  const { alerts } = useAlerts();
  const n = alerts?.length ?? 0;
  const critical = alerts?.some((a) => a.severity === 'critical');
  return (
    <NavLink to="/alerts" className={`bell ${n ? 'has-alerts' : ''} ${critical ? 'is-critical' : ''}`} aria-label={`${n} open alerts`}>
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
        <path d="M12 3a6 6 0 0 0-6 6v3.6L4.3 15.4A1 1 0 0 0 5.2 17h13.6a1 1 0 0 0 .9-1.6L18 12.6V9a6 6 0 0 0-6-6Zm-2.5 15a2.5 2.5 0 0 0 5 0Z" fill="currentColor" />
      </svg>
      <span className="bell-count">{n}</span>
    </NavLink>
  );
}

export default function App() {
  const names = useMachineNames();
  return (
    <BrowserRouter>
      <ToastHost names={names}>
        <div className="page">
          <nav className="topnav">
            <NavLink to="/" end className="brand">
              Predict-Twin
            </NavLink>
            <NavLink to="/" end>
              Fleet
            </NavLink>
            <NavLink to="/alerts">Alerts</NavLink>
            <Bell />
          </nav>
          <Routes>
            <Route path="/" element={<FleetPage />} />
            <Route path="/machines/:id" element={<MachinePage />} />
            <Route path="/alerts" element={<AlertsPage names={names} />} />
            <Route path="*" element={<FleetPage />} />
          </Routes>
        </div>
      </ToastHost>
    </BrowserRouter>
  );
}
