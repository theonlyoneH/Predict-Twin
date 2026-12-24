/**
 * Procedural 3D models of the built-in twins (motor, Pi 4B, sensor PCB, laser, ultrasonic level) (units ≈ 1 cm; each model fits in ~10 units).
 * Every clickable part is wrapped in <Part id>; its meshes use <SMat id> so they tint with
 * the part's status (amber / pulsing red) and highlight on hover or selection.
 */
import { Html, RoundedBox } from '@react-three/drei';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { createContext, useContext, useMemo, useRef, type ReactNode } from 'react';
import * as THREE from 'three';
import { PI_TEMP_HOT, PI_TEMP_WARN, type Level } from './parts';

export interface TwinCtx {
  levelOf: (id: string) => Level;
  hover: string | null;
  selected: string | null;
  colors: Record<Level, string>;
  values: Record<string, number | null>;
  knobs: Record<string, unknown>;
  interactive: boolean;
  /** Reduced motion: no pulses, spins or shaking; a critical part glows steadily. */
  reduced: boolean;
  setHover: (id: string | null) => void;
  onSelect: (id: string | null) => void;
}
export const Ctx = createContext<TwinCtx | null>(null);
export const useTwin = () => useContext(Ctx)!;

// ---- building blocks ----------------------------------------------------------------------

export function Part({ id, children, ...rest }: { id: string; children: ReactNode } & Omit<JSX.IntrinsicElements['group'], 'id'>) {
  const c = useTwin();
  if (!c.interactive) return <group {...rest}>{children}</group>;
  return (
    <group
      {...rest}
      onPointerOver={(e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        c.setHover(id);
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={(e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        c.setHover(null);
        document.body.style.cursor = '';
      }}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation();
        c.onSelect(c.selected === id ? null : id);
      }}
    >
      {children}
    </group>
  );
}

/** Status-aware material: base colour, tinted by the part's level, brighter when hovered/selected. */
export function SMat({
  id,
  color,
  metalness = 0.1,
  roughness = 0.6,
  opacity,
  emissive,
  emissiveIntensity,
  side,
}: {
  id?: string;
  color: string;
  metalness?: number;
  roughness?: number;
  opacity?: number;
  emissive?: string;
  emissiveIntensity?: number;
  side?: THREE.Side;
}) {
  const c = useTwin();
  const ref = useRef<THREE.MeshStandardMaterial>(null);
  const level: Level = id ? c.levelOf(id) : 'none';
  const active = !!id && (c.hover === id || c.selected === id);
  const tint = level === 'warning' || level === 'critical' ? c.colors[level] : null;
  const base = useMemo(() => new THREE.Color(color), [color]);
  const mixed = useMemo(() => (tint ? base.clone().lerp(new THREE.Color(tint), 0.55) : base), [base, tint]);
  const highlight = useRef(0);
  const shown = useRef({ col: '', k: -1 });

  useFrame(({ clock }, dt) => {
    const m = ref.current;
    if (!m || emissive) return;
    // the state colour applies at once; only the hover / selection highlight fades (~150 ms)
    let k = 0;
    if (level === 'warning') k = 0.35;
    if (level === 'critical') k = c.reduced ? 0.7 : 0.45 + 0.35 * (0.5 + 0.5 * Math.sin(clock.elapsedTime * 5));
    const goal = active ? 0.25 : 0;
    highlight.current = c.reduced || Math.abs(goal - highlight.current) < 0.004 ? goal : highlight.current + (goal - highlight.current) * Math.min(1, dt * 18);
    k += highlight.current;
    const col = tint ?? '#7fa2ff';
    if (shown.current.col !== col) m.emissive.set(col);
    if (shown.current.k !== k) m.emissiveIntensity = k;
    shown.current.col = col;
    shown.current.k = k;
  });

  return (
    <meshStandardMaterial
      ref={ref}
      color={mixed}
      metalness={metalness}
      roughness={roughness}
      transparent={opacity != null}
      opacity={opacity ?? 1}
      emissive={emissive ?? '#000000'}
      emissiveIntensity={emissiveIntensity ?? 0}
      side={side ?? THREE.FrontSide}
    />
  );
}

export function Box({
  id,
  size,
  color,
  metalness,
  roughness,
  ...rest
}: { id?: string; size: [number, number, number]; color: string; metalness?: number; roughness?: number } & Omit<JSX.IntrinsicElements['mesh'], 'id'>) {
  return (
    <mesh castShadow receiveShadow {...rest}>
      <boxGeometry args={size} />
      <SMat id={id} color={color} metalness={metalness} roughness={roughness} />
    </mesh>
  );
}

export function Cyl({
  id,
  r,
  h,
  color,
  seg = 32,
  r2,
  metalness,
  roughness,
  ...rest
}: { id?: string; r: number; h: number; color: string; seg?: number; r2?: number; metalness?: number; roughness?: number } & Omit<JSX.IntrinsicElements['mesh'], 'id'>) {
  return (
    <mesh castShadow receiveShadow {...rest}>
      <cylinderGeometry args={[r2 ?? r, r, h, seg]} />
      <SMat id={id} color={color} metalness={metalness} roughness={roughness} />
    </mesh>
  );
}

/** A status LED that glows in the part's level colour. */
export function Led({ id, position, size = 0.18 }: { id: string; position: [number, number, number]; size?: number }) {
  const c = useTwin();
  const lvl = c.levelOf(id);
  const col = lvl === 'none' ? '#555' : c.colors[lvl];
  return (
    <mesh position={position}>
      <boxGeometry args={[size, size * 0.6, size * 0.7]} />
      <meshStandardMaterial color={col} emissive={col} emissiveIntensity={lvl === 'none' ? 0 : 1.6} toneMapped={false} />
    </mesh>
  );
}

const PCB_GREEN = '#1d6b45';
const SILVER = '#c9ced6';
const BLACK = '#1b1e22';
const GOLD = '#d4a640';

function PinHeader({ cols, rows = 2, pitch = 0.254, position }: { cols: number; rows?: number; pitch?: number; position: [number, number, number] }) {
  const pins = useMemo(() => {
    const out: [number, number][] = [];
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) out.push([(i - (cols - 1) / 2) * pitch, (j - (rows - 1) / 2) * pitch]);
    return out;
  }, [cols, rows, pitch]);
  return (
    <group position={position}>
      <Box size={[cols * pitch, 0.25, rows * pitch]} color={BLACK} position={[0, 0.125, 0]} />
      {pins.map(([x, z], i) => (
        <mesh key={i} position={[x, 0.45, z]}>
          <boxGeometry args={[0.064, 0.6, 0.064]} />
          <meshStandardMaterial color={GOLD} metalness={0.9} roughness={0.25} />
        </mesh>
      ))}
    </group>
  );
}

export function Spinner({ speed, children, axis = 'y' }: { speed: number; children: ReactNode; axis?: 'x' | 'y' | 'z' }) {
  const { reduced } = useTwin();
  const ref = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (ref.current && !reduced) ref.current.rotation[axis] += speed * dt;
  });
  return <group ref={ref}>{children}</group>;
}

// ---- Raspberry Pi 4B ------------------------------------------------------------------------
// Laid out from the Raspberry Pi 4B mechanical drawing (85 × 56 mm, 1 unit = 10 mm).
// x runs left → right (USB/Ethernet on the right edge), z runs from the GPIO edge (-z) to the
// edge with USB-C, micro-HDMI and audio (+z). The board's underside is at y = 0.

const BOARD_T = 0.14;
const Y0 = BOARD_T; // top of the board
/** Board position in mm (from the left edge, from the GPIO edge) → world [x, z]. */
const P = (mx: number, mz: number): [number, number] => [mx / 10 - 4.25, mz / 10 - 2.8];
const HOLES: [number, number][] = [
  [3.5, 3.5],
  [61.5, 3.5],
  [3.5, 52.5],
  [61.5, 52.5],
];
const DARK = '#08090b';
const PLASTIC = '#121417';
const METAL = { color: '#c3c8cf', metalness: 0.85, roughness: 0.28 };

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function useBoardGeometry() {
  return useMemo(() => {
    const w = 8.5;
    const d = 5.6;
    const r = 0.3;
    const s = new THREE.Shape();
    // shape space is (x, -z): after rotating -90° about x it lies in the x-z plane
    s.moveTo(-w / 2 + r, d / 2);
    s.lineTo(w / 2 - r, d / 2);
    s.quadraticCurveTo(w / 2, d / 2, w / 2, d / 2 - r);
    s.lineTo(w / 2, -d / 2 + r);
    s.quadraticCurveTo(w / 2, -d / 2, w / 2 - r, -d / 2);
    s.lineTo(-w / 2 + r, -d / 2);
    s.quadraticCurveTo(-w / 2, -d / 2, -w / 2, -d / 2 + r);
    s.lineTo(-w / 2, d / 2 - r);
    s.quadraticCurveTo(-w / 2, d / 2, -w / 2 + r, d / 2);
    for (const [mx, mz] of HOLES) {
      const [x, z] = P(mx, mz);
      const h = new THREE.Path();
      h.absarc(x, -z, 0.137, 0, Math.PI * 2, true);
      s.holes.push(h);
    }
    return new THREE.ExtrudeGeometry(s, { depth: BOARD_T, bevelEnabled: false, curveSegments: 16 });
  }, []);
}

/** Port opening: a dark recess flush with a face; `face` is the axis the opening looks along. */
function Hole({ at, size, face, color = DARK }: { at: [number, number, number]; size: [number, number]; face: 'x' | 'z'; color?: string }) {
  const dims: [number, number, number] = face === 'x' ? [0.03, size[1], size[0]] : [size[0], size[1], 0.03];
  return (
    <mesh position={at}>
      <boxGeometry args={dims} />
      <meshStandardMaterial color={color} roughness={0.9} />
    </mesh>
  );
}

/** Stacked USB-A pair on the right edge, opening towards +x. */
function UsbPair({ mz, tongue }: { mz: number; tongue: string }) {
  const [x, z] = P(78.25, mz);
  const front = x + 0.875;
  return (
    <group>
      <Box size={[1.75, 1.6, 1.475]} position={[x, Y0 + 0.8, z]} {...METAL} />
      {[0.42, 1.18].map((dy) => (
        <group key={dy}>
          <Hole at={[front, Y0 + dy, z]} size={[1.25, 0.56]} face="x" />
          <mesh position={[front + 0.02, Y0 + dy + 0.09, z]}>
            <boxGeometry args={[0.03, 0.18, 1.05]} />
            <meshStandardMaterial color={tongue} roughness={0.5} />
          </mesh>
          {[-0.3, -0.1, 0.1, 0.3].map((cz) => (
            <mesh key={cz} position={[front + 0.025, Y0 + dy, z + cz]}>
              <boxGeometry args={[0.02, 0.03, 0.12]} />
              <meshStandardMaterial color={GOLD} metalness={0.9} roughness={0.3} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  );
}

function Ethernet() {
  const [x, z] = P(76.5, 10.25);
  const front = x + 1.0625;
  return (
    <group>
      <Box size={[2.125, 1.35, 1.59]} position={[x, Y0 + 0.675, z]} {...METAL} />
      <Hole at={[front, Y0 + 0.62, z]} size={[1.2, 0.92]} face="x" />
      <Hole at={[front + 0.005, Y0 + 0.2, z]} size={[0.5, 0.2]} face="x" />
      {Array.from({ length: 8 }, (_, i) => (
        <mesh key={i} position={[front + 0.02, Y0 + 0.98, z - 0.42 + i * 0.12]}>
          <boxGeometry args={[0.02, 0.1, 0.05]} />
          <meshStandardMaterial color={GOLD} metalness={0.9} roughness={0.3} />
        </mesh>
      ))}
      <mesh position={[front + 0.02, Y0 + 1.2, z - 0.62]}>
        <boxGeometry args={[0.02, 0.12, 0.22]} />
        <meshStandardMaterial color="#ffb000" emissive="#ffb000" emissiveIntensity={1} toneMapped={false} />
      </mesh>
      <mesh position={[front + 0.02, Y0 + 1.2, z + 0.62]}>
        <boxGeometry args={[0.02, 0.12, 0.22]} />
        <meshStandardMaterial color="#29d46a" emissive="#29d46a" emissiveIntensity={1.5} toneMapped={false} />
      </mesh>
    </group>
  );
}

/** USB-C power input on the bottom edge (opening towards +z). */
function UsbC() {
  const [x, z] = P(11.2, 52.6);
  const front = z + 0.3675;
  return (
    <group>
      <RoundedBox args={[0.9, 0.32, 0.735]} radius={0.12} smoothness={4} position={[x, Y0 + 0.16, z]} castShadow>
        <SMat id="power" color={METAL.color} metalness={METAL.metalness} roughness={METAL.roughness} />
      </RoundedBox>
      <RoundedBox args={[0.78, 0.2, 0.04]} radius={0.09} smoothness={4} position={[x, Y0 + 0.16, front - 0.005]}>
        <meshStandardMaterial color={DARK} roughness={0.9} />
      </RoundedBox>
      <mesh position={[x, Y0 + 0.16, front + 0.012]}>
        <boxGeometry args={[0.58, 0.06, 0.02]} />
        <meshStandardMaterial color={PLASTIC} />
      </mesh>
    </group>
  );
}

function MicroHdmi({ mx }: { mx: number }) {
  const [x, z] = P(mx, 52.75);
  const front = z + 0.375;
  return (
    <group>
      <Box size={[0.75, 0.35, 0.75]} position={[x, Y0 + 0.175, z]} {...METAL} />
      <Hole at={[x, Y0 + 0.18, front]} size={[0.62, 0.2]} face="z" />
      <mesh position={[x, Y0 + 0.2, front + 0.015]}>
        <boxGeometry args={[0.46, 0.05, 0.02]} />
        <meshStandardMaterial color={PLASTIC} />
      </mesh>
    </group>
  );
}

function AudioJack() {
  const [x, z] = P(54, 49.75);
  return (
    <group>
      <Box size={[0.7, 0.6, 1.25]} position={[x, Y0 + 0.3, z]} color={PLASTIC} roughness={0.6} />
      <Cyl r={0.3} h={0.25} color={PLASTIC} rotation-x={Math.PI / 2} position={[x, Y0 + 0.3, z + 0.75]} roughness={0.6} />
      <Cyl r={0.17} h={0.02} color={DARK} rotation-x={Math.PI / 2} position={[x, Y0 + 0.3, z + 0.88]} />
    </group>
  );
}

/** Flat-flex connector (CSI camera / DSI display) with its brown latch. */
function Ffc({ mx, mz, along }: { mx: number; mz: number; along: 'x' | 'z' }) {
  const [x, z] = P(mx, mz);
  const s: [number, number, number] = along === 'x' ? [2.2, 0.5, 0.35] : [0.35, 0.5, 2.2];
  const l: [number, number, number] = along === 'x' ? [2.15, 0.1, 0.28] : [0.28, 0.1, 2.15];
  return (
    <group>
      <Box size={s} position={[x, Y0 + 0.25, z]} color="#f1efe8" roughness={0.6} />
      <Box size={l} position={[x, Y0 + 0.55, z]} color="#7b5a3a" roughness={0.6} />
    </group>
  );
}

function Chip({ mx, mz, w, d, h = 0.08, color = BLACK, metal = false }: { mx: number; mz: number; w: number; d: number; h?: number; color?: string; metal?: boolean }) {
  const [x, z] = P(mx, mz);
  return <Box size={[w, h, d]} position={[x, Y0 + h / 2, z]} color={color} metalness={metal ? 0.8 : 0.1} roughness={metal ? 0.3 : 0.55} />;
}

/** Heat on the board around the SoC: a glow whose size and colour follow the CPU temperature. */
function HeatGlow({ at }: { at: [number, number] }) {
  const c = useTwin();
  const temp = c.values.cpu_temp ?? null;
  const shown = useRef(temp ?? 40);
  const disc = useRef<THREE.Mesh>(null);
  const mat = useRef<THREE.MeshBasicMaterial>(null);
  const light = useRef<THREE.PointLight>(null);
  const tex = useMemo(
    () =>
      canvasTexture(128, 128, (g) => {
        const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
        grad.addColorStop(0, 'rgba(255,255,255,1)');
        grad.addColorStop(0.45, 'rgba(255,255,255,0.55)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, 128, 128);
      }),
    [],
  );
  const cool = useMemo(() => new THREE.Color('#ffb020'), []);
  const hot = useMemo(() => new THREE.Color('#ff1e10'), []);
  useFrame(({ clock }, dt) => {
    if (temp != null) shown.current += (temp - shown.current) * (c.reduced ? 1 : Math.min(1, dt * 2));
    const t = Math.min(1, Math.max(0, (shown.current - 55) / 25)); // 55 °C: nothing · 80 °C: full red
    const pulse = t > 0.85 && !c.reduced ? 0.12 * Math.sin(clock.elapsedTime * 6) : 0;
    if (disc.current) disc.current.scale.setScalar(1.4 + 3.4 * t + pulse);
    if (mat.current) {
      mat.current.opacity = t === 0 ? 0 : 0.3 + 0.65 * t;
      mat.current.color.copy(cool).lerp(hot, Math.min(1, t * 1.4));
    }
    if (light.current) {
      light.current.intensity = 8 * t;
      light.current.color.copy(cool).lerp(hot, Math.min(1, t * 1.4));
    }
  });
  return (
    <group position={[at[0], Y0 + 0.004, at[1]]}>
      <mesh ref={disc} rotation-x={-Math.PI / 2} renderOrder={2}>
        <planeGeometry args={[1, 1]} />
        <meshBasicMaterial ref={mat} map={tex} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <pointLight ref={light} position={[0, 0.9, 0]} distance={4} decay={1.5} intensity={0} />
    </group>
  );
}

/** Floating CPU temperature read-out above the fan. */
function TempChip({ at }: { at: [number, number, number] }) {
  const c = useTwin();
  const t = c.values.cpu_temp;
  if (!c.interactive || t == null) return null;
  const lvl = t >= PI_TEMP_HOT ? 'critical' : t >= PI_TEMP_WARN ? 'warning' : 'good';
  return (
    <Html position={at} center zIndexRange={[30, 0]}>
      <div className={`heat-chip lvl-${lvl}`}>
        <span>CPU</span> {t.toFixed(1)} °C
      </div>
    </Html>
  );
}

export const PI_SOC: [number, number] = P(26, 31);

export function PiModel() {
  const c = useTwin();
  const fanOn = c.knobs.fanOk !== false && c.values.soft_temp_limit !== 1;
  const noFan = c.knobs.noFan === true; // bare heatsink, no fan fitted
  const board = useBoardGeometry();
  const silk = useMemo(
    () =>
      canvasTexture(512, 96, (g) => {
        g.fillStyle = '#f4f4ef';
        g.font = 'bold 44px Arial, sans-serif';
        g.fillText('Raspberry Pi 4 Model B', 8, 50);
        g.font = '26px Arial, sans-serif';
        g.fillText('© Raspberry Pi 2018', 10, 86);
      }),
    [],
  );
  const fanLead = useMemo(
    () => new THREE.CatmullRomCurve3([new THREE.Vector3(1.2, 0, -1.0), new THREE.Vector3(1.6, -0.3, -1.8), new THREE.Vector3(2.3, -0.5, -2.55)]),
    [],
  );
  const [sx, sz] = PI_SOC;
  const [lx, lz] = P(38, 44.5);

  return (
    <group>
      {/* board, with the real mounting holes */}
      <mesh geometry={board} rotation-x={-Math.PI / 2} castShadow receiveShadow>
        <meshStandardMaterial color={PCB_GREEN} roughness={0.5} metalness={0.05} />
      </mesh>
      {HOLES.map(([mx, mz], i) => {
        const [x, z] = P(mx, mz);
        return (
          <mesh key={i} position={[x, Y0 + 0.003, z]} rotation-x={-Math.PI / 2}>
            <ringGeometry args={[0.14, 0.31, 32]} />
            <meshStandardMaterial color={GOLD} metalness={0.85} roughness={0.3} />
          </mesh>
        );
      })}
      <mesh position={[lx, Y0 + 0.003, lz]} rotation-x={-Math.PI / 2}>
        <planeGeometry args={[2.6, 0.49]} />
        <meshBasicMaterial map={silk} transparent depthWrite={false} />
      </mesh>

      <HeatGlow at={PI_SOC} />

      {/* 40-pin GPIO and the PoE header */}
      <PinHeader cols={20} position={[P(32.5, 3.5)[0], Y0, P(32.5, 3.5)[1]]} />
      <PinHeader cols={2} position={[P(66.5, 8.5)[0], Y0, P(66.5, 8.5)[1]]} />

      {/* chips */}
      <Part id="soc">
        <Box id="soc" size={[1.5, 0.12, 1.5]} position={[sx, Y0 + 0.06, sz]} color="#d4d8de" metalness={0.8} roughness={0.3} />
      </Part>
      <Part id="ram">
        <Box id="ram" size={[1.0, 0.1, 1.5]} position={[P(45, 32)[0], Y0 + 0.05, P(45, 32)[1]]} color={BLACK} />
      </Part>
      <Chip mx={14} mz={13} w={1.3} d={1.05} h={0.14} color="#cfd3d8" metal />
      <Chip mx={58} mz={17} w={0.6} d={0.6} />
      <Chip mx={58} mz={41} w={0.62} d={0.62} />
      <Chip mx={36} mz={20} w={0.25} d={0.4} h={0.1} color="#d9cfa6" />
      <Chip mx={8} mz={21} w={0.6} d={0.25} h={0.06} color={GOLD} metal />

      {/* status LEDs at the left edge: PWR (red, off on under-voltage) and ACT (green, flickers) */}
      <mesh position={[P(1.8, 40.5)[0], Y0 + 0.04, P(1.8, 40.5)[1]]}>
        <boxGeometry args={[0.12, 0.08, 0.2]} />
        <meshStandardMaterial color="#ff2a20" emissive="#ff2a20" emissiveIntensity={c.values.undervoltage === 1 ? 0.05 : 2.2} toneMapped={false} />
      </mesh>
      <mesh position={[P(1.8, 43.5)[0], Y0 + 0.04, P(1.8, 43.5)[1]]}>
        <boxGeometry args={[0.12, 0.08, 0.2]} />
        <meshStandardMaterial color="#2bdc6a" emissive="#2bdc6a" emissiveIntensity={1} toneMapped={false} />
      </mesh>

      {/* heatsink and a 25 mm fan on the SoC */}
      <Part id="cooling">
        <Box id="cooling" size={[1.5, 0.08, 1.5]} position={[sx, Y0 + 0.16, sz]} color="#9aa3af" metalness={0.8} roughness={0.35} />
        {Array.from({ length: 8 }, (_, i) => (
          <Box key={i} id="cooling" size={[1.5, 0.5, 0.06]} position={[sx, Y0 + 0.45, sz - 0.68 + i * 0.194]} color="#9aa3af" metalness={0.8} roughness={0.35} />
        ))}
        {!noFan && (
        <group position={[sx, Y0 + 1.0, sz]}>
          <RoundedBox args={[2.5, 0.6, 2.5]} radius={0.12} smoothness={3} castShadow>
            <SMat id="cooling" color="#1d2025" />
          </RoundedBox>
          <mesh position={[0, 0.301, 0]} rotation-x={-Math.PI / 2}>
            <circleGeometry args={[1.12, 48]} />
            <meshStandardMaterial color="#050607" />
          </mesh>
          {[
            [-1, -1],
            [1, -1],
            [-1, 1],
            [1, 1],
          ].map(([dx, dz], i) => (
            <Cyl key={i} r={0.08} h={0.04} color={SILVER} metalness={0.9} position={[dx * 1.02, 0.31, dz * 1.02]} />
          ))}
          <group position={[0, 0.25, 0]}>
            <Spinner speed={fanOn ? 20 : 0}>
              {Array.from({ length: 7 }, (_, i) => (
                <group key={i} rotation-y={(i / 7) * Math.PI * 2}>
                  <mesh position={[0, 0, 0.6]} rotation-z={0.35}>
                    <boxGeometry args={[0.38, 0.03, 0.85]} />
                    <SMat id="cooling" color="#30353d" />
                  </mesh>
                </group>
              ))}
              <Cyl id="cooling" r={0.34} h={0.1} color="#3b414a" />
            </Spinner>
          </group>
          {/* fan lead to the GPIO 5 V pins */}
          <mesh>
            <tubeGeometry args={[fanLead, 16, 0.03, 6, false]} />
            <meshStandardMaterial color="#d22" />
          </mesh>
        </group>
        )}
      </Part>
      <TempChip at={[sx, Y0 + (noFan ? 1.2 : 2.05), sz]} />

      {/* right edge: Gigabit Ethernet, USB 3.0 (blue), USB 2.0 (black) */}
      <Ethernet />
      <UsbPair mz={29} tongue="#1d5fd6" />
      <UsbPair mz={47} tongue="#1b1d21" />

      {/* bottom edge: USB-C power, 2 × micro-HDMI, camera connector, audio/AV; display connector on the left */}
      <Part id="power">
        <UsbC />
        <Chip mx={13} mz={45} w={0.5} d={0.5} />
      </Part>
      <MicroHdmi mx={26} />
      <MicroHdmi mx={39.5} />
      <Ffc mx={45} mz={51.5} along="x" />
      <AudioJack />
      <Ffc mx={3.5} mz={28} along="z" />

      {/* microSD slot underneath, card sticking out on the left */}
      <Part id="sd">
        <Box id="sd" size={[1.25, 0.12, 1.25]} position={[P(9, 28)[0], -0.06, P(9, 28)[1]]} color={SILVER} metalness={0.8} roughness={0.3} />
        <Box id="sd" size={[1.5, 0.08, 1.1]} position={[P(5, 28)[0], -0.1, P(5, 28)[1]]} color="#24282f" />
      </Part>
    </group>
  );
}

// ---- Electric motor (M1) --------------------------------------------------------------------
// Axis along x; drive end (shaft) at +x, cooling fan cover at -x.

export function MotorModel() {
  const c = useTwin();
  const rpm = c.values.rpm ?? 0;
  const vib = c.values.vibration ?? 0;
  const shake = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (!shake.current) return;
    if (c.reduced) return void shake.current.position.set(0, 0, 0);
    const a = Math.min(0.06, Math.max(0, (vib - 1.5) * 0.012));
    const t = clock.elapsedTime * 60;
    shake.current.position.set(0, a * Math.sin(t), a * Math.cos(t * 1.3));
  });
  const spin = rpm > 0 ? (rpm / 60) * 2 * Math.PI * 0.05 : 0; // slowed 20× so it can be seen
  const BLUE = '#2f5b8f';
  const R = 1.45;
  return (
    <group position={[-0.4, 1.75, 0]}>
      <group ref={shake}>
        {/* frame with cooling fins */}
        <Part id="motor">
          <Cyl id="motor" r={R} h={4.2} color={BLUE} rotation-z={Math.PI / 2} metalness={0.35} roughness={0.5} />
          {Array.from({ length: 18 }, (_, i) => {
            const a = (i / 18) * Math.PI * 2;
            return (
              <Box key={i} id="motor" size={[4.0, 0.12, 0.32]} color={BLUE} metalness={0.35} roughness={0.5} position={[0, Math.cos(a) * (R + 0.12), Math.sin(a) * (R + 0.12)]} rotation-x={-a} />
            );
          })}
          {/* terminal box */}
          <Box id="motor" size={[1.3, 0.7, 1.2]} color={BLUE} metalness={0.35} roughness={0.5} position={[0.3, R + 0.45, 0]} />
          <Box size={[1.35, 0.08, 1.25]} color="#25486f" position={[0.3, R + 0.82, 0]} />
          <Cyl r={0.16} h={0.5} color={BLACK} rotation-x={Math.PI / 2} position={[0.3, R + 0.45, 0.8]} />
        </Part>

        <Part id="frame">
          {/* fan cover (non-drive end) */}
          <Cyl id="frame" r={R + 0.05} r2={R - 0.1} h={1.2} color="#3a3f46" rotation-z={Math.PI / 2} position={[-2.7, 0, 0]} />
          <mesh position={[-3.31, 0, 0]} rotation-y={-Math.PI / 2}>
            <circleGeometry args={[R - 0.12, 32]} />
            <meshStandardMaterial color="#101214" />
          </mesh>
          {Array.from({ length: 6 }, (_, i) => (
            <mesh key={i} position={[-3.32, 0, 0]} rotation-y={-Math.PI / 2}>
              <ringGeometry args={[0.25 + i * 0.2, 0.3 + i * 0.2, 32]} />
              <meshStandardMaterial color="#5a6068" side={THREE.DoubleSide} />
            </mesh>
          ))}
          {/* feet */}
          <Box id="frame" size={[3.6, 0.25, 3.4]} color="#2b3036" position={[0, -R - 0.3, 0]} />
          <Box id="frame" size={[2.6, 0.5, 0.35]} color={BLUE} position={[0, -R + 0.05, 1.0]} />
          <Box id="frame" size={[2.6, 0.5, 0.35]} color={BLUE} position={[0, -R + 0.05, -1.0]} />
          {/* nameplate */}
          <Box size={[0.9, 0.5, 0.02]} color={SILVER} metalness={0.8} roughness={0.3} position={[-0.6, 0.2, R + 0.24]} />
          <Led id="frame" position={[0.85, R + 0.84, 0.4]} size={0.22} />
        </Part>

        {/* drive-end shield with bearing housing */}
        <Part id="bearing">
          <Cyl id="bearing" r={R + 0.05} r2={R - 0.25} h={0.5} color="#3d4855" rotation-z={-Math.PI / 2} position={[2.35, 0, 0]} metalness={0.5} roughness={0.4} />
          <Cyl id="bearing" r={0.65} h={0.5} color="#8b96a3" rotation-z={Math.PI / 2} position={[2.8, 0, 0]} metalness={0.8} roughness={0.3} />
        </Part>
      </group>

      {/* shaft, key and coupling */}
      <Part id="shaft">
        <group position={[3.0, 0, 0]}>
          <Spinner speed={spin} axis="x">
            <Cyl id="shaft" r={0.28} h={1.6} color="#b8c0ca" rotation-z={Math.PI / 2} position={[0.8, 0, 0]} metalness={0.9} roughness={0.25} />
            <Box id="shaft" size={[0.8, 0.12, 0.14]} color="#7a828d" position={[0.9, 0.3, 0]} />
            <Cyl id="shaft" r={0.62} h={0.7} color="#d07a2a" rotation-z={Math.PI / 2} position={[1.75, 0, 0]} metalness={0.4} roughness={0.45} />
            {Array.from({ length: 6 }, (_, i) => {
              const a = (i / 6) * Math.PI * 2;
              return <Box key={i} size={[0.72, 0.16, 0.16]} color="#2a2d31" position={[1.75, Math.cos(a) * 0.45, Math.sin(a) * 0.45]} />;
            })}
          </Spinner>
        </group>
      </Part>
    </group>
  );
}

// ---- Sensor PCB with attached sensor -----------------------------------------------------

export function PcbModel() {
  const c = useTwin();
  const loose = c.knobs.sensorOk === false;
  const T = 0.16;
  const top = T / 2;
  const wireColors = ['#d33', '#222', '#e6c02a', '#2f6fe0'];
  const curves = useMemo(
    () =>
      wireColors.map((_, i) => {
        const dz = (i - 1.5) * 0.12;
        return new THREE.CatmullRomCurve3([
          new THREE.Vector3(3.1, top + 0.3, 0.9 + dz),
          new THREE.Vector3(3.9, top + 0.9, 1.0 + dz),
          new THREE.Vector3(4.8, top + 1.1, 1.3 + dz),
          new THREE.Vector3(5.6, top + 0.75, 1.5 + dz),
        ]);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [top],
  );
  return (
    <group position={[-1.2, 0.6, 0]}>
      {/* board */}
      <mesh castShadow receiveShadow>
        <boxGeometry args={[6.6, T, 4.4]} />
        <meshStandardMaterial color="#1b3f8a" roughness={0.5} />
      </mesh>
      {/* traces */}
      {[
        [[-1.2, 0.2], [2.4, 0.04]],
        [[0.8, -0.9], [0.04, 1.8]],
        [[-2.2, -0.6], [1.6, 0.04]],
        [[1.6, 1.1], [2.6, 0.04]],
        [[-0.4, 1.4], [0.04, 1.2]],
      ].map(([[x, z], [w, d]], i) => (
        <mesh key={i} position={[x, top + 0.004, z]}>
          <boxGeometry args={[w, 0.006, d]} />
          <meshStandardMaterial color="#c8893a" metalness={0.8} roughness={0.35} />
        </mesh>
      ))}

      <Part id="mcu">
        <Box id="mcu" size={[1.4, 0.16, 1.4]} color={BLACK} position={[0.2, top + 0.08, -0.2]} />
        {Array.from({ length: 4 }, (_, side) =>
          Array.from({ length: 10 }, (_, i) => {
            const off = -0.6 + i * 0.133;
            const pos: [number, number, number] =
              side === 0 ? [0.2 + off, top + 0.03, -0.98] : side === 1 ? [0.2 + off, top + 0.03, 0.58] : side === 2 ? [-0.58, top + 0.03, -0.2 + off] : [0.98, top + 0.03, -0.2 + off];
            return (
              <mesh key={`${side}-${i}`} position={pos}>
                <boxGeometry args={side < 2 ? [0.05, 0.03, 0.18] : [0.18, 0.03, 0.05]} />
                <meshStandardMaterial color={SILVER} metalness={0.9} roughness={0.3} />
              </mesh>
            );
          }),
        )}
        <Box size={[0.5, 0.18, 0.22]} color={SILVER} metalness={0.8} roughness={0.3} position={[1.4, top + 0.09, -1.1]} />
        <Led id="mcu" position={[-0.9, top + 0.05, -1.6]} />
      </Part>

      <Part id="regulator">
        <Box id="regulator" size={[0.7, 0.16, 0.65]} color={BLACK} position={[-2.2, top + 0.08, 0.6]} />
        <Box id="regulator" size={[0.5, 0.03, 0.3]} color={SILVER} metalness={0.9} roughness={0.3} position={[-2.2, top + 0.02, 1.05]} />
        <Cyl id="regulator" r={0.32} h={0.9} color="#20232a" position={[-2.3, top + 0.45, -0.6]} />
        <Cyl r={0.33} h={0.05} color={SILVER} metalness={0.8} position={[-2.3, top + 0.92, -0.6]} />
        <Cyl id="regulator" r={0.25} h={0.7} color="#20232a" position={[-1.4, top + 0.35, 1.3]} />
        <Cyl r={0.26} h={0.05} color={SILVER} metalness={0.8} position={[-1.4, top + 0.72, 1.3]} />
        <Led id="regulator" position={[-2.9, top + 0.05, -1.6]} />
      </Part>

      {/* power input + header */}
      <Box size={[0.9, 0.45, 0.8]} color={SILVER} metalness={0.8} roughness={0.3} position={[-3.0, top + 0.23, 0.6]} />
      <PinHeader cols={8} rows={1} position={[0.2, top, 1.8]} />

      <Part id="sensor">
        {/* JST connector on the board */}
        <Box id="sensor" size={[0.4, 0.45, 0.7]} color="#f2f2ee" position={[3.05, top + 0.23 + (loose ? 0.35 : 0), 0.9]} rotation-z={loose ? 0.4 : 0} />
        {curves.map((curve, i) => (
          <mesh key={i} castShadow>
            <tubeGeometry args={[curve, 32, 0.04, 8, false]} />
            <meshStandardMaterial color={wireColors[i]} roughness={0.6} />
          </mesh>
        ))}
        {/* breakout board with the sensor */}
        <group position={[6.1, top + 0.6, 1.4]} rotation-y={-0.25}>
          <mesh castShadow>
            <boxGeometry args={[1.6, 0.12, 1.4]} />
            <SMat id="sensor" color="#6a2c91" roughness={0.5} />
          </mesh>
          <Box id="sensor" size={[0.4, 0.12, 0.4]} color={SILVER} metalness={0.8} roughness={0.25} position={[0.2, 0.12, 0]} />
          <mesh position={[0.2, 0.19, 0]}>
            <cylinderGeometry args={[0.05, 0.05, 0.02, 12]} />
            <meshStandardMaterial color="#111" />
          </mesh>
          <Box id="sensor" size={[0.3, 0.35, 0.7]} color="#f2f2ee" position={[-0.6, 0.22, 0.05]} />
          <Led id="sensor" position={[0.55, 0.1, -0.45]} size={0.14} />
        </group>
      </Part>
    </group>
  );
}

// ---- Laser distance sensor -----------------------------------------------------------------
// A fixed time-of-flight sensor on a bracket; steady beam along +x to a target 500 mm away.

export function LaserModel() {
  const c = useTwin();
  const power = c.values.laser_power ?? 100;
  const signal = c.values.signal_pct ?? 90;
  const noise = c.values.noise_mm ?? 0.2;
  const dist = c.values.distance_mm;
  const dirty = c.knobs.lensClean === false;
  const SX = -2.4; // sensor centre
  const SY = 2.2;
  const FRONT = SX + 1.5;
  const TX = 4.4; // target face
  const BEAM_Y = SY + 0.38;
  const dot = useRef<THREE.Mesh>(null);
  const dotMat = useRef<THREE.MeshBasicMaterial>(null);
  const smudge = useRef<THREE.MeshStandardMaterial>(null);
  const sticker = useMemo(
    () =>
      canvasTexture(256, 128, (g) => {
        g.fillStyle = '#f2c230';
        g.fillRect(0, 0, 256, 128);
        g.fillStyle = '#111';
        g.font = 'bold 30px Arial, sans-serif';
        g.fillText('LASER CLASS 2', 18, 48);
        g.font = '22px Arial, sans-serif';
        g.fillText('DT-500 · 660 nm · 24 V', 18, 92);
      }),
    [],
  );
  const cable = useMemo(
    () =>
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(SX - 2.0, SY - 0.1, 0),
        new THREE.Vector3(SX - 2.6, SY - 0.6, 0.1),
        new THREE.Vector3(SX - 2.5, 1.0, 0.4),
        new THREE.Vector3(SX - 2.0, 0.12, 0.9),
      ]),
    [SX, SY],
  );
  useFrame(() => {
    if (dot.current) {
      // the measured spot shakes with the distance noise
      const j = c.reduced ? 0 : Math.min(0.12, noise * 0.03);
      dot.current.position.y = BEAM_Y + (Math.random() - 0.5) * j;
      dot.current.position.z = (Math.random() - 0.5) * j;
      dot.current.scale.setScalar(0.6 + 0.6 * (signal / 100));
    }
    if (dotMat.current) dotMat.current.opacity = 0.35 + 0.65 * (signal / 100);
    if (smudge.current) smudge.current.opacity += ((dirty ? 0.75 : 0) - smudge.current.opacity) * (c.reduced ? 1 : 0.02);
  });
  const beamOpacity = 0.25 + 0.55 * (power / 100);

  return (
    <group>
      {/* stand and bracket */}
      <Box size={[2.2, 0.15, 1.8]} position={[SX - 0.8, 0.075, 0]} color="#2f343b" metalness={0.5} roughness={0.4} />
      <Cyl r={0.13} h={1.3} color="#9aa3ad" metalness={0.85} roughness={0.3} position={[SX - 1.2, 0.75, 0]} />
      <Box size={[1.6, 0.08, 1.0]} position={[SX - 0.6, SY - 0.84, 0]} color="#9aa3ad" metalness={0.85} roughness={0.3} />

      <Part id="electronics">
        <RoundedBox args={[3.0, 1.6, 1.1]} radius={0.14} smoothness={4} position={[SX, SY, 0]} castShadow>
          <SMat id="electronics" color="#3a4049" metalness={0.35} roughness={0.45} />
        </RoundedBox>
        {/* top: power/status LED, output LED and teach button */}
        <Led id="electronics" position={[SX - 0.9, SY + 0.81, -0.2]} size={0.16} />
        <mesh position={[SX - 0.5, SY + 0.81, -0.2]}>
          <boxGeometry args={[0.16, 0.1, 0.11]} />
          <meshStandardMaterial color="#ffc21a" emissive="#ffc21a" emissiveIntensity={signal > 50 ? 1.6 : 0.05} toneMapped={false} />
        </mesh>
        <Cyl r={0.12} h={0.06} color="#1b1d20" position={[SX + 0.3, SY + 0.82, -0.2]} />
        <mesh position={[SX + 0.2, SY + 0.05, 0.552]}>
          <planeGeometry args={[1.4, 0.7]} />
          <meshStandardMaterial map={sticker} roughness={0.6} />
        </mesh>
        {/* M12 connector and cable */}
        <Cyl r={0.24} h={0.55} color={SILVER} metalness={0.9} roughness={0.25} rotation-z={Math.PI / 2} position={[SX - 1.75, SY - 0.1, 0]} />
        <mesh castShadow>
          <tubeGeometry args={[cable, 40, 0.09, 10, false]} />
          <meshStandardMaterial color="#1a1b1e" roughness={0.7} />
        </mesh>
      </Part>

      {/* front: receiving lens (optics) and the laser emitter above it */}
      <Part id="optics">
        <mesh position={[FRONT + 0.02, SY, 0]}>
          <boxGeometry args={[0.05, 1.32, 0.9]} />
          <SMat id="optics" color="#0b0d10" roughness={0.2} metalness={0.4} />
        </mesh>
        <Cyl id="optics" r={0.33} h={0.06} color="#1c2a3a" metalness={0.6} roughness={0.08} rotation-z={Math.PI / 2} position={[FRONT + 0.06, SY - 0.22, 0]} />
        <mesh position={[FRONT + 0.1, SY - 0.22, 0]} rotation-y={Math.PI / 2}>
          <circleGeometry args={[0.34, 32]} />
          <meshStandardMaterial ref={smudge} color="#6b5a3e" transparent opacity={0} roughness={1} depthWrite={false} />
        </mesh>
      </Part>
      <Part id="laser">
        <Cyl id="laser" r={0.13} h={0.08} color="#4a1010" metalness={0.4} roughness={0.1} rotation-z={Math.PI / 2} position={[FRONT + 0.06, BEAM_Y, 0]} />
        <mesh position={[FRONT + 0.105, BEAM_Y, 0]} rotation-y={Math.PI / 2}>
          <circleGeometry args={[0.06, 20]} />
          <meshBasicMaterial color="#ff2a1a" toneMapped={false} />
        </mesh>
      </Part>

      {/* the beam: steady; brightness follows the laser output */}
      <mesh position={[(FRONT + TX) / 2, BEAM_Y, 0]} rotation-z={Math.PI / 2}>
        <cylinderGeometry args={[0.014, 0.014, TX - FRONT, 8]} />
        <meshBasicMaterial color="#ff2a1a" transparent opacity={beamOpacity} toneMapped={false} />
      </mesh>
      <mesh position={[(FRONT + TX) / 2, BEAM_Y, 0]} rotation-z={Math.PI / 2}>
        <cylinderGeometry args={[0.05, 0.05, TX - FRONT, 12]} />
        <meshBasicMaterial color="#ff2a1a" transparent opacity={beamOpacity * 0.18} depthWrite={false} toneMapped={false} />
      </mesh>

      {/* target */}
      <Box size={[0.08, 1.8, 1.8]} position={[TX + 0.04, SY + 0.2, 0]} color="#d9dde2" roughness={0.8} />
      <Cyl r={0.08} h={1.3} color="#9aa3ad" metalness={0.8} position={[TX + 0.2, 0.75, 0]} />
      <Box size={[1.0, 0.12, 1.0]} position={[TX + 0.2, 0.06, 0]} color="#2f343b" />
      <mesh ref={dot} position={[TX - 0.005, BEAM_Y, 0]} rotation-y={-Math.PI / 2}>
        <circleGeometry args={[0.07, 24]} />
        <meshBasicMaterial ref={dotMat} color="#ff2a1a" transparent toneMapped={false} />
      </mesh>
      {c.interactive && dist != null && (
        <Html position={[(FRONT + TX) / 2, BEAM_Y + 0.4, 0]} center zIndexRange={[30, 0]}>
          <div className="heat-chip lvl-good">
            <span>Distance</span> {dist.toFixed(1)} mm
          </div>
        </Html>
      )}
    </group>
  );
}

// ---- Ultrasonic level sensor on a tank -----------------------------------------------------
// A 2 m process tank, cut away towards the viewer so the liquid shows. The sensor sits on the roof
// nozzle with its transducer face looking down; pulses travel to the surface and the echo comes back.

const TANK_R = 1.9;
const FLOOR = 0.35; // tank floor (inside)
const FACE = 4.6; // transducer face
const ROOF = 4.9; // top of the roof
const MM_PER_UNIT = 2000 / (FACE - FLOOR);
const BLOCK_U = 250 / MM_PER_UNIT; // blocking distance: the 100 % mark sits this far below the face
const CUT = { start: Math.PI / 2, length: Math.PI * 1.5 }; // the open quarter faces +x / +z

export function LevelModel() {
  const c = useTwin();
  const levelPct = c.values.level_pct;
  const echo = c.values.echo_pct ?? 85;
  const dist = c.values.distance_mm;
  const fogged = c.knobs.faceClean === false;
  const surf = useRef(FLOOR + (FACE - BLOCK_U - FLOOR) * ((levelPct ?? 50) / 100));
  const liquid = useRef<THREE.Group>(null);
  const pulse = useRef<THREE.Mesh>(null);
  const pulseMat = useRef<THREE.MeshBasicMaterial>(null);
  const drops = useRef<THREE.MeshStandardMaterial>(null);
  const cable = useMemo(
    () =>
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.55, ROOF + 1.0, 0),
        new THREE.Vector3(-1.2, ROOF + 1.1, 0),
        new THREE.Vector3(-1.9, ROOF + 0.4, 0.2),
        new THREE.Vector3(-2.15, ROOF - 0.4, 0.4),
      ]),
    [],
  );
  const dropAt = useMemo(
    () =>
      Array.from({ length: 9 }, (_, i) => {
        const a = (i / 9) * Math.PI * 2 + 0.4;
        const r = i % 3 === 0 ? 0.05 : 0.13;
        return [Math.cos(a) * r, Math.sin(a) * r] as [number, number];
      }),
    [],
  );

  useFrame(({ clock }, dt) => {
    // the liquid follows the measured level smoothly
    const target = FLOOR + (FACE - BLOCK_U - FLOOR) * Math.min(100, Math.max(0, levelPct ?? 50)) / 100;
    surf.current += (target - surf.current) * (c.reduced ? 1 : Math.min(1, dt * 2));
    const h = Math.max(0.02, surf.current - FLOOR);
    if (liquid.current) {
      liquid.current.scale.y = h;
      liquid.current.position.y = FLOOR + h / 2;
    }
    // one pulse ~ every 1.2 s: down to the surface (bright), back up as the echo (as strong as the echo)
    // (reduced motion: the echo stands still halfway up)
    const ph = c.reduced ? 0.75 : (clock.elapsedTime / 1.2) % 1;
    const down = ph < 0.5;
    const k = down ? ph / 0.5 : (ph - 0.5) / 0.5;
    const y = down ? FACE - (FACE - surf.current) * k : surf.current + (FACE - surf.current) * k;
    const r = 0.25 + (down ? 0.9 * k : 0.9 + 0.5 * k);
    if (pulse.current) {
      pulse.current.position.y = y;
      pulse.current.scale.setScalar(r);
    }
    if (pulseMat.current) pulseMat.current.opacity = (down ? 0.55 * (1 - 0.4 * k) : 0.5 * (echo / 100) * (1 - k)) + 0.02;
    if (drops.current) drops.current.opacity += ((fogged ? 0.9 : 0) - drops.current.opacity) * (c.reduced ? 1 : 0.03);
  });

  const STEEL = { color: '#b9c1ca', metalness: 0.75, roughness: 0.35 };
  return (
    <group>
      {/* legs and skirt */}
      {[0, 1, 2, 3].map((i) => {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        return <Cyl key={i} r={0.1} h={FLOOR + 0.05} color="#59616b" metalness={0.6} position={[Math.cos(a) * (TANK_R - 0.3), (FLOOR + 0.05) / 2, Math.sin(a) * (TANK_R - 0.3)]} />;
      })}

      <Part id="tank">
        {/* cut-away shell, floor and roof */}
        <mesh castShadow receiveShadow position={[0, (FLOOR + FACE + 0.15) / 2, 0]}>
          <cylinderGeometry args={[TANK_R, TANK_R, FACE + 0.15 - FLOOR, 48, 1, true, CUT.start, CUT.length]} />
          <SMat id="tank" {...STEEL} side={THREE.DoubleSide} />
        </mesh>
        <mesh receiveShadow position={[0, FLOOR - 0.05, 0]}>
          <cylinderGeometry args={[TANK_R, TANK_R, 0.1, 48, 1, false, CUT.start, CUT.length]} />
          <SMat id="tank" {...STEEL} side={THREE.DoubleSide} />
        </mesh>
        <mesh castShadow position={[0, FACE + 0.15 + 0.07, 0]}>
          <cylinderGeometry args={[TANK_R - 0.25, TANK_R, 0.14, 48, 1, false, CUT.start, CUT.length]} />
          <SMat id="tank" {...STEEL} side={THREE.DoubleSide} />
        </mesh>
        {/* level marks on the inside of the shell */}
        {[0, 25, 50, 75, 100].map((p) => (
          <Box key={p} size={[0.04, 0.03, 0.35]} color={p === 100 ? '#ef4c40' : '#3a4049'} position={[-TANK_R + 0.03, FLOOR + (FACE - BLOCK_U - FLOOR) * (p / 100), 0]} />
        ))}
        {/* inlet: pipe through the roof with an elbow; outlet with a hand valve at the bottom (+x side) */}
        <Cyl r={0.16} h={0.9} color="#8a939d" metalness={0.7} roughness={0.35} position={[-1.0, ROOF + 0.3, -0.6]} />
        <Cyl r={0.16} h={1.2} color="#8a939d" metalness={0.7} roughness={0.35} rotation-z={Math.PI / 2} position={[-1.55, ROOF + 0.75, -0.6]} />
        <Cyl r={0.24} h={0.08} color="#8a939d" metalness={0.7} position={[-1.0, ROOF + 0.02, -0.6]} />
        <Cyl r={0.16} h={1.3} color="#8a939d" metalness={0.7} roughness={0.35} rotation-z={Math.PI / 2} position={[2.25, FLOOR + 0.35, -0.9]} />
        <Box size={[0.4, 0.42, 0.42]} color="#c0392b" position={[2.55, FLOOR + 0.35, -0.9]} />
        <Cyl r={0.05} h={0.35} color="#222" position={[2.55, FLOOR + 0.72, -0.9]} />
        <Cyl r={0.3} h={0.04} color="#c0392b" position={[2.55, FLOOR + 0.9, -0.9]} />
        {/* the liquid: a unit-height cylinder scaled to the level */}
        <group ref={liquid}>
          <mesh>
            <cylinderGeometry args={[TANK_R - 0.06, TANK_R - 0.06, 1, 48]} />
            <meshStandardMaterial color="#2f7fd0" transparent opacity={0.72} roughness={0.15} metalness={0.1} depthWrite={false} />
          </mesh>
        </group>
      </Part>

      {/* the ultrasonic pulse (down) and its echo (up) */}
      <mesh ref={pulse} rotation-x={-Math.PI / 2} position={[0, FACE, 0]}>
        <ringGeometry args={[0.8, 1, 40]} />
        <meshBasicMaterial ref={pulseMat} color="#7fd1ff" transparent opacity={0.4} side={THREE.DoubleSide} depthWrite={false} toneMapped={false} />
      </mesh>

      <Part id="face">
        {/* transducer horn through the roof; its face looks down into the tank */}
        <Cyl id="face" r={0.26} h={ROOF + 0.1 - FACE} color="#2c3138" metalness={0.4} position={[0, (ROOF + 0.1 + FACE) / 2, 0]} />
        <mesh position={[0, FACE - 0.005, 0]} rotation-x={Math.PI / 2}>
          <circleGeometry args={[0.25, 32]} />
          <SMat id="face" color="#d8dde3" metalness={0.3} roughness={0.5} />
        </mesh>
        {/* condensation droplets (fade in when the face fogs up) */}
        {dropAt.map(([x, z], i) => (
          <mesh key={i} position={[x, FACE - 0.04, z]}>
            <sphereGeometry args={[0.045, 10, 8]} />
            <meshStandardMaterial ref={i === 0 ? drops : undefined} color="#cfe8ff" transparent opacity={0} roughness={0.05} metalness={0.2} depthWrite={false} />
          </mesh>
        ))}
      </Part>

      <Part id="transducer">
        {/* roof nozzle flange and the sensor body (the piezo sits inside) */}
        <Cyl id="transducer" r={0.5} h={0.12} {...STEEL} position={[0, ROOF + 0.16, 0]} />
        <Cyl id="transducer" r={0.34} h={0.75} color="#3a4049" metalness={0.35} roughness={0.45} position={[0, ROOF + 0.6, 0]} />
        {Array.from({ length: 6 }, (_, i) => {
          const a = (i / 6) * Math.PI * 2;
          return <Cyl key={i} r={0.05} h={0.08} color={SILVER} metalness={0.9} position={[Math.cos(a) * 0.42, ROOF + 0.26, Math.sin(a) * 0.42]} />;
        })}
      </Part>

      <Part id="electronics">
        <RoundedBox args={[1.0, 0.55, 1.0]} radius={0.1} smoothness={4} position={[0, ROOF + 1.25, 0]} castShadow>
          <SMat id="electronics" color="#e4e7eb" metalness={0.2} roughness={0.5} />
        </RoundedBox>
        {/* display window */}
        <mesh position={[0, ROOF + 1.25, 0.505]}>
          <planeGeometry args={[0.62, 0.3]} />
          <meshStandardMaterial color="#0e2a1f" emissive="#1c5c3c" emissiveIntensity={0.6} roughness={0.3} />
        </mesh>
        <Led id="electronics" position={[0.36, ROOF + 1.53, 0.3]} size={0.13} />
        {/* M12 connector and cable */}
        <Cyl r={0.12} h={0.4} color={SILVER} metalness={0.9} roughness={0.25} rotation-z={Math.PI / 2} position={[-0.65, ROOF + 1.0, 0]} />
        <mesh castShadow>
          <tubeGeometry args={[cable, 40, 0.07, 10, false]} />
          <meshStandardMaterial color="#1a1b1e" roughness={0.7} />
        </mesh>
      </Part>

      {c.interactive && levelPct != null && (
        <Html position={[-2.7, 2.4, 1.2]} center zIndexRange={[30, 0]}>
          <div className="heat-chip lvl-good">
            <span>Level</span> {levelPct.toFixed(1)} %{dist != null ? ` · ${dist.toFixed(0)} mm` : ''}
          </div>
        </Html>
      )}
    </group>
  );
}

