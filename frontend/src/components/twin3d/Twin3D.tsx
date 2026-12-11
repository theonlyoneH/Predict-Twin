/**
 * Interactive 3D digital twin: drag to rotate, scroll to zoom, click a part to inspect it.
 * Loaded lazily (three.js is large), see MachineTwin / FleetPage.
 */
import { ContactShadows, Environment, Grid, Html, Lightformer, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { Ctx, LaserModel, LevelModel, MotorModel, PcbModel, PiModel, type TwinCtx } from './models';
import { LEVEL_TEXT, type Level, type Part } from './parts';
import { GeneratedModel } from './generated';
import type { TwinSpec } from '../../types';

type Kind = 'pi' | 'pump' | 'pcb' | 'laser' | 'level' | 'generated';

interface View {
  camera: [number, number, number];
  target: [number, number, number];
  lift: number;
  maxPolar: number;
  model: () => JSX.Element;
  labels: Record<string, [number, number, number]>;
  /** Static call-outs for things that have no sensor (ports, connectors). */
  notes?: { text: string; at: [number, number, number] }[];
  thumbScale: number;
}

const VIEWS: Record<Kind, View> = {
  pi: {
    camera: [6.5, 6.2, 8],
    target: [0.2, 0.5, 0.2],
    lift: 0.2,
    maxPolar: Math.PI,
    model: PiModel,
    thumbScale: 1,
    labels: { soc: [-0.5, 0.35, 1.35], cooling: [-3.0, 1.05, 1.6], ram: [0.25, 0.55, -0.1], power: [-3.13, 0.75, 3.35], sd: [-4.75, -0.25, 0] },
    notes: [
      { text: 'Gigabit Ethernet', at: [4.6, 1.85, -1.78] },
      { text: 'USB 3.0 ×2', at: [5.15, 1.05, 0.1] },
      { text: 'USB 2.0 ×2', at: [5.15, 1.05, 1.9] },
      { text: 'micro-HDMI ×2', at: [-0.95, 0.75, 3.4] },
      { text: 'Audio / AV', at: [1.15, 0.95, 3.45] },
      { text: 'CSI camera', at: [0.25, 1.0, 2.25] },
      { text: '40-pin GPIO', at: [-1.0, 1.3, -2.6] },
      { text: 'DSI display', at: [-4.5, 0.75, 0.9] },
    ],
  },
  pump: {
    camera: [7.5, 5.5, 9],
    target: [0.4, 1.5, 0],
    lift: 0.15,
    maxPolar: Math.PI * 0.55,
    model: MotorModel,
    thumbScale: 0.95,
    labels: { motor: [-0.6, 4.0, 0], bearing: [2.0, 3.6, 0], shaft: [4.4, 2.9, 0], frame: [-3.1, 3.6, 0] },
  },
  pcb: {
    camera: [4, 7.5, 9],
    target: [0.6, 0.6, 0.3],
    lift: 0,
    maxPolar: Math.PI,
    model: PcbModel,
    thumbScale: 0.95,
    labels: { mcu: [-1.0, 1.4, -0.2], regulator: [-3.5, 2.0, -0.6], sensor: [4.9, 2.1, 1.4] },
  },
  laser: {
    camera: [3.5, 4.5, 9.5],
    target: [0.6, 1.7, 0],
    lift: 0,
    maxPolar: Math.PI * 0.55,
    model: LaserModel,
    thumbScale: 0.8,
    labels: { optics: [-0.3, 1.25, 0.75], laser: [-0.4, 3.25, 0.3], electronics: [-2.6, 3.4, 0] },
    notes: [{ text: 'Target · 500 mm', at: [4.5, 3.45, 0] }],
  },
  level: {
    camera: [8.5, 7.5, 11.5],
    target: [-0.3, 3.0, 0],
    lift: 0,
    maxPolar: Math.PI * 0.55,
    model: LevelModel,
    thumbScale: 0.72,
    labels: { face: [0.95, 4.25, 0.95], transducer: [-0.95, 5.55, 0.4], electronics: [-0.4, 6.65, 0], tank: [2.25, 1.3, 1.2] },
    notes: [
      { text: 'Inlet', at: [-2.2, 5.95, -0.6] },
      { text: 'Outlet valve', at: [2.55, 1.6, -0.9] },
    ],
  },
  // labels are placed by the generated model itself (from the spec)
  generated: {
    camera: [7.5, 6, 10],
    target: [0, 2.2, 0],
    lift: 0,
    maxPolar: Math.PI * 0.6,
    model: () => <group />,
    thumbScale: 0.85,
    labels: {},
  },
};

/** Theme colours from the CSS custom properties (re-read when the theme changes). */
function useThemeColors() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const obs = new MutationObserver(() => setTick((t) => t + 1));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const on = () => setTick((t) => t + 1);
    mq?.addEventListener?.('change', on);
    return () => {
      obs.disconnect();
      mq?.removeEventListener?.('change', on);
    };
  }, []);
  return useMemo(() => {
    const cs = getComputedStyle(document.documentElement);
    const g = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
    return {
      level: { good: g('--good', '#3dbb6e'), warning: g('--warning', '#f0b020'), critical: g('--critical', '#ef4c40'), none: g('--offline', '#6b7584') } as Record<Level, string>,
      grid: g('--axis', '#46505e'),
      gridSoft: g('--grid', '#2a323d'),
      dark: (cs.getPropertyValue('color-scheme').trim() || 'light') === 'dark',
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
}

function ResetView({ view, resetKey, controls }: { view: View; resetKey: number; controls: React.RefObject<OrbitControlsImpl> }) {
  const camera = useThree((s) => s.camera);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      controls.current?.target.set(...view.target);
      controls.current?.update();
      return;
    }
    camera.position.set(...view.camera);
    controls.current?.target.set(...view.target);
    controls.current?.update();
  }, [resetKey, view, camera, controls]);
  return null;
}

function Turntable({ children, speed }: { children: ReactNode; speed: number }) {
  const ref = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (ref.current) ref.current.rotation.y += speed * dt;
  });
  return <group ref={ref}>{children}</group>;
}

export interface Twin3DProps {
  twin: Kind;
  parts: Part[];
  values: Record<string, number | null>;
  knobs?: Record<string, unknown>;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** Small, non-interactive turntable (fleet cards). */
  compact?: boolean;
  showLabels?: boolean;
  autoRotate?: boolean;
  resetKey?: number;
  /** Generated twins: the machine and its twin spec. */
  machineId?: number;
  spec?: TwinSpec | null;
  /** Generated twins with a 3D model: the part whose anchor the next click sets. */
  placing?: string | null;
  onPlace?: (partId: string, anchor: [number, number, number], node: string | null) => void;
  /** Generated twins with a 3D model: receives one preview image after the model has rendered. */
  onSnapshot?: (dataUrl: string) => void;
}

export default function Twin3D({
  twin,
  parts,
  values,
  knobs = {},
  selected = null,
  onSelect = () => {},
  compact = false,
  showLabels = true,
  autoRotate = false,
  resetKey = 0,
  machineId = 0,
  spec = null,
  placing = null,
  onPlace,
  onSnapshot,
}: Twin3DProps) {
  const view = VIEWS[twin];
  const colors = useThemeColors();
  const [hover, setHover] = useState<string | null>(null);
  const controls = useRef<OrbitControlsImpl>(null);
  const levels = useMemo(() => Object.fromEntries(parts.map((p) => [p.id, p.level])), [parts]);

  const ctx: TwinCtx = {
    levelOf: (id) => levels[id] ?? 'none',
    hover,
    selected,
    colors: colors.level,
    values,
    knobs,
    interactive: !compact,
    setHover,
    onSelect,
  };
  const Model = view.model;
  const body =
    twin === 'generated' && spec ? (
      <GeneratedModel machineId={machineId} spec={spec} parts={parts} showLabels={showLabels && !compact} placing={placing} onPlace={onPlace} onSnapshot={compact ? undefined : onSnapshot} />
    ) : (
      <Model />
    );
  const camera = compact ? (view.camera.map((v) => v * (twin === 'laser' ? 1.05 : 0.95)) as [number, number, number]) : view.camera;

  useEffect(() => () => void (document.body.style.cursor = ''), []);

  return (
    <Canvas
      className="twin3d-canvas"
      dpr={compact ? [1, 1.5] : [1, 2]}
      camera={{ position: camera, fov: compact ? 32 : 38, near: 0.1, far: 200 }}
      gl={{ antialias: true, alpha: true, preserveDrawingBuffer: false }}
      onPointerMissed={() => !compact && onSelect(null)}
    >
      <Ctx.Provider value={ctx}>
        <ambientLight intensity={colors.dark ? 0.35 : 0.5} />
        <directionalLight position={[6, 12, 8]} intensity={1.6} />
        <directionalLight position={[-8, 6, -6]} intensity={0.5} color="#a8c4ff" />
        <Environment resolution={128}>
          <Lightformer intensity={2} position={[0, 6, 0]} rotation-x={Math.PI / 2} scale={[12, 12, 1]} />
          <Lightformer intensity={1.2} position={[-8, 2, 4]} rotation-y={Math.PI / 2} scale={[10, 3, 1]} />
          <Lightformer intensity={1.2} position={[8, 2, -4]} rotation-y={-Math.PI / 2} scale={[10, 3, 1]} color="#cfe0ff" />
        </Environment>

        {compact ? (
          <Turntable speed={0.35}>
            <group position={[0, view.lift, 0]} scale={view.thumbScale}>
              {body}
            </group>
          </Turntable>
        ) : (
          <group position={[0, view.lift, 0]}>
            {body}
            {showLabels &&
              parts.map((p) => {
                const pos = view.labels[p.id];
                if (!pos) return null;
                return (
                  <Html key={p.id} position={pos} center zIndexRange={[20, 0]} style={{ pointerEvents: 'auto' }}>
                    <button
                      className={`twin3d-label lvl-${p.level} ${selected === p.id ? 'is-selected' : ''} ${hover === p.id ? 'is-hover' : ''}`}
                      onClick={() => onSelect(selected === p.id ? null : p.id)}
                      onMouseEnter={() => setHover(p.id)}
                      onMouseLeave={() => setHover(null)}
                      title={`${p.name}: ${LEVEL_TEXT[p.level]}`}
                    >
                      <i aria-hidden />
                      {p.name}
                    </button>
                  </Html>
                );
              })}
            {showLabels &&
              view.notes?.map((n) => (
                <Html key={n.text} position={n.at} center zIndexRange={[15, 0]}>
                  <div className="twin3d-note">{n.text}</div>
                </Html>
              ))}
          </group>
        )}

        <ContactShadows position={[0, 0, 0]} opacity={colors.dark ? 0.6 : 0.35} scale={16} blur={2.4} far={6} resolution={512} />
        {!compact && (
          <Grid
            position={[0, -0.002, 0]}
            infiniteGrid
            cellSize={0.5}
            sectionSize={2.5}
            cellThickness={0.5}
            sectionThickness={1}
            cellColor={colors.gridSoft}
            sectionColor={colors.grid}
            fadeDistance={28}
            fadeStrength={1.5}
          />
        )}
        {!compact && (
          <>
            <OrbitControls
              ref={controls}
              makeDefault
              enableDamping
              dampingFactor={0.08}
              enablePan={false}
              minDistance={4}
              maxDistance={24}
              maxPolarAngle={view.maxPolar}
              autoRotate={autoRotate}
              autoRotateSpeed={0.9}
            />
            <ResetView view={view} resetKey={resetKey} controls={controls} />
          </>
        )}
      </Ctx.Provider>
    </Canvas>
  );
}
