import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAlerts, useFleet } from '../hooks/useData';
import { useSocketOpen } from '../hooks/useWebSocket';
import { reconnectNow } from '../live';
import { healthBand, type FleetMachine } from '../types';
import { applyTheme, loadTheme, type ThemePref } from '../util';
import { IconBack, IconBell, IconChevronDown, IconFleet, IconMonitor, IconMoon, IconSettings, IconSun, IconWifiOff } from './icons';
import { Menu } from './ui';

/** Status dot for a machine: band colour + shape-free label carried by aria/title. */
export function machineState(m: FleetMachine): { cls: string; label: string } {
  if (!m.available) return { cls: 'offline', label: 'Offline' };
  const b = healthBand(m.latestHealth?.healthPct);
  if (!b) return { cls: 'unknown', label: 'No score yet' };
  return { cls: b, label: b === 'good' ? 'Healthy' : b === 'warning' ? 'Degraded' : 'Critical' };
}

export function StatusDot({ m }: { m: FleetMachine }) {
  const s = machineState(m);
  return <span className={`dot dot-${s.cls}`} title={s.label} aria-label={s.label} role="img" />;
}

function ThemeToggle() {
  const [pref, setPref] = useState<ThemePref>(loadTheme);
  useEffect(() => applyTheme(pref), [pref]);
  const next: Record<ThemePref, ThemePref> = { system: 'light', light: 'dark', dark: 'system' };
  const icon = pref === 'light' ? <IconSun /> : pref === 'dark' ? <IconMoon /> : <IconMonitor />;
  const label = pref === 'system' ? 'Theme: system' : `Theme: ${pref}`;
  return (
    <button className="side-btn" onClick={() => setPref(next[pref])} title={`${label} (click to change)`} aria-label={`${label}, click to change`}>
      {icon}
      <span className="side-label">{pref === 'system' ? 'System theme' : pref === 'light' ? 'Light theme' : 'Dark theme'}</span>
    </button>
  );
}

function Sidebar() {
  const { machines } = useFleet();
  const { alerts } = useAlerts();
  const open = alerts?.length ?? 0;
  const critical = alerts?.filter((a) => a.severity === 'critical').length ?? 0;
  return (
    <aside className="sidebar" aria-label="Main navigation">
      <Link to="/" className="brand">
        <span className="brand-mark" aria-hidden>
          PT
        </span>
        <span className="side-label">Predict-Twin</span>
      </Link>
      <nav className="side-nav">
        <NavLink to="/" end className="side-link">
          <IconFleet />
          <span className="side-label">Fleet</span>
        </NavLink>
        <NavLink to="/alerts" className="side-link">
          <IconBell />
          <span className="side-label">Alerts</span>
          {open > 0 && (
            <span className={`count ${critical ? 'count-critical' : 'count-warning'}`} aria-label={`${open} open alerts`}>
              {open}
            </span>
          )}
        </NavLink>
        <NavLink to="/machines" end className="side-link">
          <IconSettings />
          <span className="side-label">Manage machines</span>
        </NavLink>
        <div className="side-section side-label">Machines</div>
        {machines?.map((m) => (
          <NavLink key={m.id} to={`/machines/${m.id}`} className="side-link side-machine">
            <StatusDot m={m} />
            <span className="side-label">{m.name}</span>
            <span className="side-meta side-label">
              {m.available && m.latestHealth?.healthPct != null ? `${Math.round(m.latestHealth.healthPct)} %` : ''}
            </span>
          </NavLink>
        ))}
      </nav>
      <div className="side-foot">
        <ThemeToggle />
      </div>
    </aside>
  );
}

function MobileNav() {
  const { alerts } = useAlerts();
  const open = alerts?.length ?? 0;
  return (
    <nav className="mobile-nav" aria-label="Main navigation">
      <NavLink to="/" end>
        <IconFleet />
        <span>Fleet</span>
      </NavLink>
      <NavLink to="/alerts">
        <IconBell />
        <span>Alerts{open ? ` (${open})` : ''}</span>
      </NavLink>
      <NavLink to="/machines" end>
        <IconSettings />
        <span>Machines</span>
      </NavLink>
    </nav>
  );
}

function ConnectionBanner() {
  const open = useSocketOpen();
  const [shown, setShown] = useState(false);
  // Don't flash the banner during the first connect.
  useEffect(() => {
    if (open) {
      setShown(false);
      return;
    }
    const t = window.setTimeout(() => setShown(true), 2500);
    return () => window.clearTimeout(t);
  }, [open]);
  if (!shown) return null;
  return (
    <div className="conn-banner" role="status">
      <IconWifiOff />
      <span>Lost connection to the backend. Live values are paused; reconnecting automatically…</span>
      <button className="link-btn" onClick={reconnectNow}>
        Retry now
      </button>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <div className="shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <Sidebar />
      <div className="shell-main">
        <ConnectionBanner />
        <main id="main" className="content">
          {children}
        </main>
      </div>
      <MobileNav />
    </div>
  );
}

// ---- page header ------------------------------------------------------------------------

export interface Crumb {
  label: string;
  to?: string;
}

/** Go back in history when there is somewhere to go back to inside the app, else to `fallback`. */
export function useBack(fallback: string) {
  const nav = useNavigate();
  return () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) nav(-1);
    else nav(fallback);
  };
}

export function PageHeader({
  title,
  subtitle,
  crumbs,
  back,
  actions,
  titleSlot,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  crumbs?: Crumb[];
  back?: string;
  actions?: ReactNode;
  titleSlot?: ReactNode;
}) {
  const goBack = useBack(back ?? '/');
  return (
    <header className="page-header">
      <div className="page-header-left">
        {back && (
          <button className="back-btn" onClick={goBack} aria-label="Back">
            <IconBack />
            <span>Back</span>
          </button>
        )}
        <div className="page-title-block">
          {crumbs && crumbs.length > 0 && (
            <nav className="crumbs" aria-label="Breadcrumb">
              {crumbs.map((c, i) => (
                <span key={i}>
                  {c.to ? <Link to={c.to}>{c.label}</Link> : <span aria-current="page">{c.label}</span>}
                  {i < crumbs.length - 1 && <span className="crumb-sep">/</span>}
                </span>
              ))}
            </nav>
          )}
          <div className="page-title-row">
            <h1>{title}</h1>
            {titleSlot}
          </div>
          {subtitle && <div className="page-subtitle">{subtitle}</div>}
        </div>
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

/** Dropdown to jump to another machine (keeps the current tab); `[` / `]` step through machines. */
export function MachineSwitcher({ currentId, tab }: { currentId: number; tab: string }) {
  const { machines } = useFleet();
  const nav = useNavigate();
  const list = machines ?? [];
  const current = list.find((m) => m.id === currentId);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== '[' && e.key !== ']') return;
      const i = list.findIndex((m) => m.id === currentId);
      if (i < 0 || list.length < 2) return;
      const next = list[(i + (e.key === ']' ? 1 : -1) + list.length) % list.length];
      nav(`/machines/${next.id}/${tab}`);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [list, currentId, tab, nav]);

  if (list.length < 2) return null;
  return (
    <Menu
      label="Switch machine"
      trigger={
        <span className="switcher-trigger">
          {current && <StatusDot m={current} />}
          <span>Switch</span>
          <IconChevronDown size={16} />
        </span>
      }
    >
      {(close) => (
        <>
          {list.map((m) => (
            <button
              key={m.id}
              role="menuitem"
              className={`menu-item ${m.id === currentId ? 'is-current' : ''}`}
              onClick={() => {
                close();
                nav(`/machines/${m.id}/${tab}`);
              }}
            >
              <StatusDot m={m} />
              <span className="menu-item-name">{m.name}</span>
              <span className="menu-item-meta">
                {m.available ? (m.latestHealth?.healthPct != null ? `${Math.round(m.latestHealth.healthPct)} %` : '—') : 'offline'}
              </span>
            </button>
          ))}
          <div className="menu-hint">Tip: press [ or ] to step through machines</div>
        </>
      )}
    </Menu>
  );
}
