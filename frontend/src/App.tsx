import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthGate, bodyRole, useAuth } from './auth';
import { ToastHost } from './components/Alerts';
import { Shell } from './components/Shell';
import { ConfirmProvider, EmptyState } from './components/ui';
import { FleetProvider, useMachineNames } from './hooks/useData';
import { AccountPage } from './pages/AccountPage';
import { AlertsPage } from './pages/AlertsPage';
import { FleetPage } from './pages/FleetPage';
import { MachineEditor } from './pages/MachineEditor';
import { MachinePage } from './pages/MachinePage';
import { MachinesPage } from './pages/MachinesPage';
import { PiLabPage } from './pages/PiLabPage';
import { SystemPage } from './pages/SystemPage';
import { UsersPage } from './pages/UsersPage';

function Routed() {
  const names = useMachineNames();
  const { user, enabled } = useAuth();
  // CSS hides .admin-only / .operator-only controls for lower roles (the API refuses them anyway)
  document.body.dataset.role = bodyRole(enabled, user);
  return (
    <ToastHost names={names}>
      <Shell>
        <Routes>
          <Route path="/" element={<FleetPage />} />
          <Route path="/machines" element={<MachinesPage />} />
          <Route path="/machines/new" element={<MachineEditor />} />
          <Route path="/machines/:id/edit" element={<MachineEditor />} />
          <Route path="/machines/:id" element={<MachinePage />} />
          <Route path="/machines/:id/:tab" element={<MachinePage />} />
          <Route path="/alerts" element={<AlertsPage />} />
          <Route path="/users" element={<UsersPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/system" element={<SystemPage />} />
          <Route path="/pi-lab" element={<PiLabPage />} />
          <Route path="*" element={<EmptyState title="Page not found">This page does not exist. Use the menu to go back to the fleet.</EmptyState>} />
        </Routes>
      </Shell>
    </ToastHost>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthGate>
      <ConfirmProvider>
        <FleetProvider>
          <Routed />
        </FleetProvider>
      </ConfirmProvider>
      </AuthGate>
    </BrowserRouter>
  );
}
