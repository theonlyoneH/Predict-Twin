/**
 * Generated digital twins (machines.twin = 'generated').
 *
 *  - No 3D model: a procedural machine is built from the parts: one module per part on a common base,
 *    shaped by the part's kind (finned heatsink, motor, cabinet, tank, controller, sensor head …).
 *  - With a 3D model (.glb uploaded or made by a text/image-to-3D generator): the model is normalised to the
 *    stage, each part gets a glowing marker at its anchor, and model meshes linked to a part are tinted with
 *    its state. In placing mode a click on the model sets the part's anchor (and links the mesh clicked).
 */
import { Html, useGLTF } from '@react-three/drei';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Component, Suspense, useEffect, useMemo, useRef, type ReactNode } from 'react';
import * as THREE from 'three';
import type { TwinPartKind, TwinSpec } from '../../types';
import { Box, Cyl, Led, Part, SMat, Spinner, useTwin } from './models';
import { LEVEL_TEXT, type Level, type Part as PartState } from './parts';

/** The model is scaled so its largest side is this many units (the built-in twins are ~8-10 units). */
const FIT = 7.5;

export interface GeneratedProps {
  machineId: number;
  spec: TwinSpec;
  parts: PartState[];
  showLabels: boolean;
  /** Part being placed: the next click on the model sets its anchor. */
  placing?: string | null;
  onPlace?: (partId: string, anchor: [number, number, number], node: string | null) => void;
  /** Called once with a small WebP/PNG preview after the 3D model has rendered (fleet-card thumbnail). */
  onSnapshot?: (dataUrl: string) => void;
}

export function GeneratedModel(props: GeneratedProps) {
  const { spec, machineId } = props;
  if (!spec.model) return <ProceduralTwin {...props} />;
  const url = `/api/machines/${machineId}/twin/model?v=${encodeURIComponent(spec.model.file)}`;
  return (
    <ModelBoundary key={url} fallback={<ProceduralTwin {...props} />}>
      <Suspense fallback={<LoadingNote />}>
        <GlbTwin {...props} url={url} />
      </Suspense>
    </ModelBoundary>
  );
}

function LoadingNote() {
  return (
    <Html center position={[0, 2, 0]}>
      <div className="twin3d-note">Loading 3D model…</div>
    </Html>
  );
}

class ModelBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: Error) {
    console.warn('[twin] 3D model failed to load, showing the procedural twin', err);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Clickable part label (same look as the built-in twins). */
function PartLabel({ part, at }: { part: PartState; at: [number, number, number] }) {
  const c = useTwin();
  if (!c.interactive) return null;
  return (
    <Html position={at} center zIndexRange={[20, 0]} style={{ pointerEvents: 'auto' }}>
      <button
        className={`twin3d-label lvl-${part.level} ${c.selected === part.id ? 'is-selected' : ''} ${c.hover === part.id ? 'is-hover' : ''}`}
        onClick={() => c.onSelect(c.selected === part.id ? null : part.id)}
        onMouseEnter={() => c.setHover(part.id)}
        onMouseLeave={() => c.setHover(null)}
        title={`${part.name}: ${LEVEL_TEXT[part.level]}`}
      >
        <i aria-hidden />
        {part.name}
      </button>
    </Html>
  );
}

// ---- procedural twin ---------------------------------------------------------------------------

const CELL = 3.3;
const BASE_H = 0.35;
const STEEL = { color: '#aeb5bf', metalness: 0.75, roughness: 0.35 };
const PAINT = '#3d6fb6';
const DARKGREY = '#2b3038';

/** Module shape per part kind; returns the module's height (for the label). */
const MODULES: Record<TwinPartKind, { h: number; el: (id: string) => JSX.Element }> = {
  thermal: {
    h: 1.75,
    el: (id) => (
      <>
        <Box id={id} size={[2.2, 0.7, 1.7]} color={DARKGREY} position={[0, 0.35, 0]} />
        {Array.from({ length: 9 }, (_, i) => (
          <Box key={i} id={id} size={[0.07, 0.95, 1.6]} color="#c7ccd3" metalness={0.8} roughness={0.3} position={[-0.96 + i * 0.24, 1.18, 0]} />
        ))}
        <Led id={id} position={[0.9, 0.45, 0.86]} />
      </>
    ),
  },
  rotating: {
    h: 1.9,
    el: (id) => (
      <>
        <Box size={[1.9, 0.3, 1.3]} color={DARKGREY} position={[0, 0.15, 0]} />
        <Cyl id={id} r={0.72} h={1.7} color={PAINT} metalness={0.4} roughness={0.45} rotation={[0, 0, Math.PI / 2]} position={[-0.1, 1.05, 0]} />
        {Array.from({ length: 8 }, (_, i) => (
          <Box key={i} id={id} size={[1.5, 0.08, 0.08]} color={PAINT} position={[-0.1, 1.05 + 0.74 * Math.cos((i / 8) * Math.PI * 2), 0.74 * Math.sin((i / 8) * Math.PI * 2)]} />
        ))}
        <group position={[0.95, 1.05, 0]} rotation={[0, 0, Math.PI / 2]}>
          <Spinner speed={4} axis="y">
            <Cyl id={id} r={0.14} h={0.7} color={STEEL.color} metalness={0.9} roughness={0.2} position={[0, -0.35, 0]} />
            <Box size={[0.08, 0.1, 0.3]} color="#d9a33a" position={[0.12, -0.55, 0]} />
          </Spinner>
        </group>
        <Cyl id={id} r={0.75} h={0.12} color="#25282d" rotation={[0, 0, Math.PI / 2]} position={[-0.98, 1.05, 0]} />
        <Led id={id} position={[-0.1, 1.82, 0.2]} />
      </>
    ),
  },
  electrical: {
    h: 2.4,
    el: (id) => (
      <>
        <Box id={id} size={[1.6, 2.3, 1.0]} color="#d5d9de" metalness={0.2} roughness={0.55} position={[0, 1.15, 0]} />
        <Box size={[1.4, 2.0, 0.04]} color="#c2c7cd" position={[0, 1.15, 0.52]} />
        <Box size={[0.08, 0.4, 0.06]} color={DARKGREY} position={[0.55, 1.2, 0.56]} />
        <Box size={[0.5, 0.3, 0.04]} color="#f2c230" position={[0, 1.95, 0.55]} />
        <Led id={id} position={[-0.45, 1.95, 0.55]} />
      </>
    ),
  },
  fluid: {
    h: 2.5,
    el: (id) => (
      <>
        <Cyl id={id} r={0.7} h={1.9} color="#9fb3c8" metalness={0.6} roughness={0.35} position={[0, 1.15, 0]} />
        <mesh position={[0, 2.1, 0]} castShadow>
          <sphereGeometry args={[0.7, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2]} />
          <SMat id={id} color="#9fb3c8" metalness={0.6} roughness={0.35} />
        </mesh>
        <Cyl r={0.16} h={1.6} color={STEEL.color} metalness={0.8} roughness={0.3} rotation={[0, 0, Math.PI / 2]} position={[0.9, 0.6, 0]} />
        <Cyl id={id} r={0.2} h={0.12} color="#e8eaed" rotation={[Math.PI / 2, 0, 0]} position={[0, 1.4, 0.72]} />
        <Led id={id} position={[0, 0.4, 0.72]} />
      </>
    ),
  },
  controller: {
    h: 1.3,
    el: (id) => (
      <>
        <Box id={id} size={[1.9, 1.2, 1.0]} color="#3a4049" position={[0, 0.6, 0]} />
        <mesh position={[-0.2, 0.72, 0.505]}>
          <planeGeometry args={[1.1, 0.6]} />
          <meshStandardMaterial color="#0d1a24" emissive="#1d4e6f" emissiveIntensity={0.5} />
        </mesh>
        <Led id={id} position={[0.65, 0.9, 0.52]} />
        <Led id={id} position={[0.65, 0.65, 0.52]} />
        <Led id={id} position={[0.65, 0.4, 0.52]} />
      </>
    ),
  },
  measurement: {
    h: 2.2,
    el: (id) => (
      <>
        <Cyl r={0.1} h={1.4} color={STEEL.color} metalness={0.8} roughness={0.3} position={[0, 0.7, 0]} />
        <Box id={id} size={[0.8, 0.6, 1.1]} color="#e2e5e9" position={[0, 1.7, 0]} />
        <Cyl id={id} r={0.2} h={0.1} color="#1a2a3a" rotation={[Math.PI / 2, 0, 0]} position={[0.1, 1.72, 0.56]} />
        <Led id={id} position={[-0.25, 1.92, 0.56]} />
      </>
    ),
  },
  environment: {
    h: 2.0,
    el: (id) => (
      <>
        <Cyl r={0.1} h={1.2} color={STEEL.color} metalness={0.8} roughness={0.3} position={[0, 0.6, 0]} />
        {[0, 1, 2, 3].map((i) => (
          <Cyl key={i} id={id} r={0.5 - i * 0.04} r2={0.42 - i * 0.04} h={0.12} color="#eef0f2" position={[0, 1.3 + i * 0.16, 0]} />
        ))}
        <Led id={id} position={[0, 1.95, 0]} size={0.16} />
      </>
    ),
  },
  generic: {
    h: 1.4,
    el: (id) => (
      <>
        <Box id={id} size={[1.6, 1.3, 1.3]} color="#7d8794" position={[0, 0.65, 0]} />
        <Led id={id} position={[0, 1.0, 0.66]} />
      </>
    ),
  },
};

function ProceduralTwin({ spec, parts, showLabels }: GeneratedProps) {
  const n = spec.parts.length;
  const cols = n <= 3 ? Math.max(1, n) : Math.min(3, Math.ceil(Math.sqrt(n)));
  const rows = Math.ceil(n / cols);
  const w = cols * CELL + 0.6;
  const d = rows * CELL + 0.6;
  const fit = Math.min(1, 9.5 / Math.max(w, d));
  const byId = new Map(parts.map((p) => [p.id, p]));

  return (
    <group scale={fit}>
      <Box size={[w, BASE_H, d]} color="#59616c" metalness={0.3} roughness={0.7} position={[0, BASE_H / 2, 0]} />
      <Box size={[w - 0.3, 0.04, d - 0.3]} color="#6b7380" position={[0, BASE_H + 0.02, 0]} />
      {spec.parts.map((p, i) => {
        const c = i % cols;
        const r = Math.floor(i / cols);
        const inRow = Math.min(cols, n - r * cols);
        const x = (c - (inRow - 1) / 2) * CELL;
        const z = (r - (rows - 1) / 2) * CELL;
        const m = MODULES[p.kind] ?? MODULES.generic;
        const state = byId.get(p.id);
        return (
          <group key={p.id} position={[x, BASE_H + 0.04, z]}>
            <Part id={p.id}>{m.el(p.id)}</Part>
            {showLabels && state && <PartLabel part={state} at={[0, m.h + 0.55 + (rows - 1 - r) * 1.1 + (c % 2) * 0.45, 0]} />}
          </group>
        );
      })}
      {/* cable tray linking the modules */}
      {n > 1 && <Box size={[w - 1, 0.12, 0.25]} color="#1f2328" position={[0, BASE_H + 0.1, -d / 2 + 0.35]} />}
    </group>
  );
}

// ---- preview snapshot -----------------------------------------------------------------------------

/**
 * After the model has been on screen for ~40 frames (textures decoded, environment lit), render one frame and read
 * the canvas right away (works without preserveDrawingBuffer), crop to the card's 2.4:1 shape and scale it down.
 */
function useSnapshot(onSnapshot?: (dataUrl: string) => void) {
  const { gl, scene, camera } = useThree();
  const frames = useRef(0);
  const done = useRef(false);
  useFrame(() => {
    if (!onSnapshot || done.current || ++frames.current < 40) return;
    done.current = true;
    try {
      gl.render(scene, camera);
      const src = gl.domElement;
      const W = 480;
      const H = 200;
      const out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      const ctx = out.getContext('2d');
      if (!ctx) return;
      const k = Math.min(src.width / W, src.height / H);
      const sw = W * k;
      const sh = H * k;
      ctx.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, W, H);
      const webp = out.toDataURL('image/webp', 0.82);
      onSnapshot(webp.startsWith('data:image/webp') ? webp : out.toDataURL('image/png'));
    } catch (err) {
      console.warn('[twin] preview snapshot failed', err);
    }
  });
}

// ---- 3D model twin -----------------------------------------------------------------------------

interface Fitted {
  scene: THREE.Group;
  scale: number;
  offset: [number, number, number];
  size: THREE.Vector3;
  meshes: THREE.Mesh[];
}

function useFitted(url: string): Fitted {
  const gltf = useGLTF(url);
  const fitted = useMemo(() => {
    const scene = gltf.scene.clone(true);
    const meshes: THREE.Mesh[] = [];
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.receiveShadow = true;
      // own materials so tinting one twin does not tint another using the same file
      m.material = Array.isArray(m.material) ? m.material.map((x) => x.clone()) : m.material.clone();
      meshes.push(m);
    });
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = FIT / Math.max(size.x, size.y, size.z, 1e-6);
    return {
      scene,
      scale,
      offset: [-center.x * scale, -box.min.y * scale, -center.z * scale] as [number, number, number],
      size: size.multiplyScalar(scale),
      meshes,
    };
  }, [gltf]);
  useEffect(
    () => () => {
      fitted.meshes.forEach((m) => (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => x.dispose()));
    },
    [fitted],
  );
  return fitted;
}

/** Where a part's marker goes before it has been placed: a ring around the model. */
function defaultAnchor(i: number, n: number, size: THREE.Vector3): [number, number, number] {
  const a = (i / Math.max(1, n)) * Math.PI * 2 - Math.PI / 2;
  const r = Math.max(size.x, size.z) / 2 + 0.6;
  return [Math.cos(a) * r, size.y * (0.35 + 0.3 * (i % 2)), Math.sin(a) * r];
}

function GlbTwin({ spec, parts, showLabels, placing, onPlace, onSnapshot, url }: GeneratedProps & { url: string }) {
  const c = useTwin();
  const wrap = useRef<THREE.Group>(null);
  const fitted = useFitted(url);
  useSnapshot(onSnapshot);
  const byId = new Map(parts.map((p) => [p.id, p]));
  const nodePart = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of spec.parts) for (const n of p.nodes ?? []) m.set(n, p.id);
    return m;
  }, [spec.parts]);
  const tint = useMemo(() => new THREE.Color(), []);

  // tint meshes linked to a part (only models made of several named meshes can have links)
  useFrame(({ clock }) => {
    for (const mesh of fitted.meshes) {
      const id = nodePart.get(mesh.name);
      const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[];
      let k = 0;
      if (id) {
        const lvl: Level = c.levelOf(id);
        const active = c.hover === id || c.selected === id;
        tint.set(lvl === 'warning' || lvl === 'critical' ? c.colors[lvl] : '#7fa2ff');
        if (lvl === 'warning') k = 0.45;
        if (lvl === 'critical') k = c.reduced ? 0.75 : 0.5 + 0.4 * (0.5 + 0.5 * Math.sin(clock.elapsedTime * 5));
        if (active) k += 0.3;
      }
      for (const m of mats) {
        if (!m.emissive) continue;
        if (m.userData.baseEmissive == null) m.userData.baseEmissive = { color: m.emissive.clone(), k: m.emissiveIntensity };
        if (k > 0) {
          m.emissive.copy(tint);
          m.emissiveIntensity = k;
        } else {
          m.emissive.copy(m.userData.baseEmissive.color);
          m.emissiveIntensity = m.userData.baseEmissive.k;
        }
      }
    }
  });

  const onModelClick = (e: ThreeEvent<MouseEvent>) => {
    if (!c.interactive) return;
    e.stopPropagation();
    if (placing && onPlace && wrap.current) {
      const p = wrap.current.worldToLocal(e.point.clone());
      const node = fitted.meshes.length > 1 && e.object.name ? e.object.name : null;
      onPlace(placing, [round(p.x), round(p.y), round(p.z)], node);
      return;
    }
    const id = nodePart.get(e.object.name);
    if (id) c.onSelect(c.selected === id ? null : id);
  };
  const onModelMove = (e: ThreeEvent<PointerEvent>) => {
    if (!c.interactive) return;
    const id = nodePart.get(e.object.name);
    document.body.style.cursor = placing ? 'crosshair' : id ? 'pointer' : '';
    if (!placing && id && c.hover !== id) c.setHover(id);
  };

  return (
    <group ref={wrap}>
      <group position={fitted.offset} scale={fitted.scale}>
        <primitive
          object={fitted.scene}
          onClick={onModelClick}
          onPointerMove={onModelMove}
          onPointerOut={(e: ThreeEvent<PointerEvent>) => {
            if (!c.interactive) return;
            document.body.style.cursor = '';
            if (c.hover && nodePart.get(e.object.name) === c.hover) c.setHover(null);
          }}
        />
      </group>
      {spec.parts.map((p, i) => {
        const at = p.anchor ?? defaultAnchor(i, spec.parts.length, fitted.size);
        const state = byId.get(p.id);
        return (
          <group key={p.id} position={at}>
            <Hotspot id={p.id} placed={!!p.anchor} />
            {showLabels && state && <PartLabel part={state} at={[0, 0.6, 0]} />}
          </group>
        );
      })}
    </group>
  );
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** Glowing marker at a part's anchor; pulses when the part is abnormal. */
function Hotspot({ id, placed }: { id: string; placed: boolean }) {
  const c = useTwin();
  const ring = useRef<THREE.Mesh>(null);
  const lvl = c.levelOf(id);
  const col = lvl === 'none' ? '#8b96a5' : c.colors[lvl];
  const active = c.hover === id || c.selected === id;
  useFrame(({ clock, camera }) => {
    const r = ring.current;
    if (!r) return;
    r.quaternion.copy(camera.quaternion);
    const pulse = lvl === 'critical' && !c.reduced ? 1 + 0.35 * (0.5 + 0.5 * Math.sin(clock.elapsedTime * 5)) : 1;
    r.scale.setScalar((active ? 1.35 : 1) * pulse);
  });
  return (
    <Part id={id}>
      <mesh>
        <sphereGeometry args={[placed ? 0.16 : 0.13, 24, 16]} />
        <meshStandardMaterial color={col} emissive={col} emissiveIntensity={lvl === 'none' ? 0.3 : 1.4} toneMapped={false} />
      </mesh>
      <mesh ref={ring}>
        <ringGeometry args={[0.24, 0.3, 40]} />
        <meshBasicMaterial color={col} transparent opacity={placed ? 0.85 : 0.45} side={THREE.DoubleSide} toneMapped={false} depthWrite={false} />
      </mesh>
      {!placed && (
        <mesh position={[0, -0.4, 0]}>
          <cylinderGeometry args={[0.012, 0.012, 0.6, 6]} />
          <meshBasicMaterial color={col} transparent opacity={0.4} />
        </mesh>
      )}
    </Part>
  );
}
