import { BrowserRouter, NavLink, Route, Routes } from 'react-router-dom';
import { FleetPage } from './pages/FleetPage';
import { MachinePage } from './pages/MachinePage';

export default function App() {
  return (
    <BrowserRouter>
      <div className="page">
        <nav className="topnav">
          <NavLink to="/" end className="brand">
            Predict-Twin
          </NavLink>
          <NavLink to="/" end>
            Fleet
          </NavLink>
        </nav>
        <Routes>
          <Route path="/" element={<FleetPage />} />
          <Route path="/machines/:id" element={<MachinePage />} />
          <Route path="*" element={<FleetPage />} />
        </Routes>
      </div>
    </BrowserRouter>
  );
}
