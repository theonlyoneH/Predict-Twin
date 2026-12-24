/**
 * Interactive 3D digital twin: drag to rotate, scroll to zoom, click a part to inspect it.
 * Loaded lazily (three.js is large), see MachineTwin / FleetPage.
 */
import { ContactShadows, Environment, Grid, Html, Lightformer, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { Ctx, LaserModel, LevelModel, MotorModel, PcbModel, PiModel, type TwinCtx } from './models';
import { LEVEL_TEXT, type Level, type Part } from './parts';
import { GeneratedModel } from './generated';
import type { TwinSpec } from '../../types';
import { useReducedMotion } from '../../motion';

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
    thumbScale: 0.82,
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
    labels: { motor: [-0.6, 4.0, 0], bearing: [2.0, 3.6, 0], shaft: [4.4, 2.9, 0], frame: [-3.3, 0.3, 1.7] },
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
    thumbScale: 0.95,
    labels: { optics: [-0.3, 1.25, 0.75], laser: [-0.4, 3.25, 0.3], electronics: [-2.6, 3.4, 0] },
    notes: [{ text: 'Target · 500 mm', at: [4.5, 3.45, 0] }],
  },
  level: {
    camera: [8.5, 7.5, 11.5],
    target: [-0.3, 3.0, 0],
    lift: 0,
    maxPolar: Math.PI * 0.55,
    model: LevelModel,
    thumbScale: 0.85,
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

/** How much further away the camera starts on a stage narrower than 5:4, so the model still fits. */
const fitFactor = (aspect: number) => Math.min(1.9, Math.max(1, 1.25 / aspect));
const RESET_MS = 280;
const easeOut = (t: number) => 1 - (1 - t) ** 4;

/** Starting view for the size of the stage, and a short eased way back to it that any drag or scroll interrupts. */
function StartView({ view, resetKey, controls, reduced }: { view: View; resetKey: number; controls: React.RefObject<OrbitControlsImpl>; reduced: boolean }) {
  const camera = useThree((s) => s.camera);
  const fit = useThree((s) => Math.round(fitFactor(s.size.width / Math.max(1, s.size.height)) * 20) / 20);
  const home = useMemo(() => {
    const target = new THREE.Vector3(...view.target);
    const offset = new THREE.Vector3(...view.camera).sub(target).multiplyScalar(fit);
    return { target, at: new THREE.Spherical().setFromVector3(offset) };
  }, [view, fit]);
  const moved = useRef(false);
  const lastReset = useRef(resetKey);
  const run = useRef<{ t: number; from: THREE.Spherical; target: THREE.Vector3 } | null>(null);

  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const stop = () => {
      moved.current = true;
      run.current = null;
    };
    c.addEventListener('start', stop);
    return () => c.removeEventListener('start', stop);
  }, [controls]);

  useLayoutEffect(() => {
    const c = controls.current;
    if (!c) return;
    const reset = lastReset.current !== resetKey;
    lastReset.current = resetKey;
    if (reset && !reduced) {
      const from = new THREE.Spherical().setFromVector3(camera.position.clone().sub(c.target));
      // the short way round
      from.theta = home.at.theta + THREE.MathUtils.euclideanModulo(from.theta - home.at.theta + Math.PI, Math.PI * 2) - Math.PI;
      run.current = { t: 0, from, target: c.target.clone() };
      moved.current = false;
    } else if (reset || !moved.current) {
      moved.current = false;
      c.target.copy(home.target);
      camera.position.setFromSpherical(home.at).add(home.target);
      c.update();
    }
  }, [resetKey, home, camera, controls, reduced]);

  useFrame((_, dt) => {
    const r = run.current;
    const c = controls.current;
    if (!r || !c) return;
    r.t = Math.min(1, r.t + (dt * 1000) / RESET_MS);
    const k = easeOut(r.t);
    const lerp = THREE.MathUtils.lerp;
    c.target.lerpVectors(r.target, home.target, k);
    camera.position
      .setFromSphericalCoords(lerp(r.from.radius, home.at.radius, k), lerp(r.from.phi, home.at.phi, k), lerp(r.from.theta, home.at.theta, k))
      .add(c.target);
    c.update();
    if (r.t === 1) run.current = null;
  });
  return null;
}

/** Card camera: aim at the middle of the model instead of the floor. */
function AimCamera({ at }: { at: [number, number, number] }) {
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);
  const [x, y, z] = at;
  useLayoutEffect(() => {
    camera.lookAt(x, y, z);
    invalidate();
  }, [camera, invalidate, x, y, z]);
  return null;
}

const CARD_FRAME_MS = 1000 / 30;

/** Cards draw at 30 frames/s, and only while on screen. With reduced motion they draw when their data changes. */
function CardFrames({ running }: { running: boolean }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    invalidate();
    if (!running) return;
    const t = window.setInterval(() => invalidate(), CARD_FRAME_MS);
    return () => window.clearInterval(t);
  }, [running, invalidate]);
  useEffect(() => invalidate());
  return null;
}

/** Reports whether the canvas is on screen. */
function Visibility({ onChange }: { onChange: (visible: boolean) => void }) {
  const el = useThree((s) => s.gl.domElement);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => onChange(es[es.length - 1].isIntersecting), { rootMargin: '80px' });
    io.observe(el);
    return () => io.disconnect();
  }, [el, onChange]);
  return null;
}

export interface Twin3DProps {
  twin: Kind;
  parts: Part[];
  values: Record<string, number | null>;
  knobs?: Record<string, unknown>;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** Small, non-interactive view (fleet cards). */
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

const NO_KNOBS: Record<string, unknown> = {};
const NO_SELECT = () => {};

export default function Twin3D({
  twin,
  parts,
  values,
  knobs = NO_KNOBS,
  selected = null,
  onSelect = NO_SELECT,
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
  const reduced = useReducedMotion();
  const [visible, setVisible] = useState(true);
  const levels = useMemo(() => Object.fromEntries(parts.map((p) => [p.id, p.level])), [parts]);

  const ctx = useMemo<TwinCtx>(
    () => ({
      levelOf: (id) => levels[id] ?? 'none',
      hover,
      selected,
      colors: colors.level,
      values,
      knobs,
      interactive: !compact,
      reduced,
      setHover,
      onSelect,
    }),
    [levels, hover, selected, colors, values, knobs, compact, reduced, onSelect],
  );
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
      // a preview snapshot counts drawn frames, so that stage keeps drawing off screen
      frameloop={compact || (!visible && !onSnapshot) ? 'demand' : 'always'}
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
          <>
            <group position={[0, view.lift, 0]} scale={view.thumbScale}>
              {body}
            </group>
            <AimCamera at={[view.target[0] * view.thumbScale, view.target[1] * view.thumbScale + view.lift, view.target[2] * view.thumbScale]} />
            <CardFrames running={visible && !reduced} />
          </>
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

        <ContactShadows position={[0, 0, 0]} opacity={colors.dark ? 0.6 : 0.35} scale={16} blur={2.4} far={6} resolution={compact ? 256 : 512} frames={compact && twin !== 'generated' ? 1 : Infinity} />
        <Visibility onChange={setVisible} />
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
              maxDistance={30}
              maxPolarAngle={view.maxPolar}
              autoRotate={autoRotate}
              autoRotateSpeed={0.9}
            />
            <StartView view={view} resetKey={resetKey} controls={controls} reduced={reduced} />
          </>
        )}
      </Ctx.Provider>
    </Canvas>
  );
}
