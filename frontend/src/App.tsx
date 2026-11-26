import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { ToastHost } from './components/Alerts';
import { Shell } from './components/Shell';
import { ConfirmProvider, EmptyState } from './components/ui';
import { FleetProvider, useMachineNames } from './hooks/useData';
import { AlertsPage } from './pages/AlertsPage';
import { FleetPage } from './pages/FleetPage';
import { MachineEditor } from './pages/MachineEditor';
import { MachinePage } from './pages/MachinePage';
import { MachinesPage } from './pages/MachinesPage';

function Routed() {
  const names = useMachineNames();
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
          <Route path="*" element={<EmptyState title="Page not found">This page does not exist. Use the menu to go back to the fleet.</EmptyState>} />
        </Routes>
      </Shell>
    </ToastHost>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ConfirmProvider>
        <FleetProvider>
          <Routed />
        </FleetProvider>
      </ConfirmProvider>
    </BrowserRouter>
  );
}
