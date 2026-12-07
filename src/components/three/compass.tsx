"use client";

/**
 * ASTROLABE — 3D COMPASS ROSE
 *
 * The brand mark is a compass: the header's compass rose, the favicon, the
 * "where do I stand" question the product answers. The astrolabe in
 * ./astrolabe.tsx is the journey instrument that drives the console; this file
 * is the compass that greets a person at the door.
 *
 * It is drawn the way a real rose card is drawn — a sixteen-point star with
 * four long cardinal points, four shorter ordinals and eight minor points —
 * extruded so the cardinals catch the light, with a raised needle that hunts
 * to a bearing instead of sitting on a fixed angle. The disc is tilted, so the
 * drawing has depth rather than being a flat decal.
 *
 * Palette is the platform palette and nothing else: brass for the rim, sand
 * gold reserved for the cardinal points and the needle's northern half, teal
 * for the minor points and the dial, the same navy the rest of the console
 * sits on.
 */

import { useMemo, useRef, useLayoutEffect, Component, type ReactNode } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Sparkles } from "@react-three/drei";
import * as THREE from "three";
import { fitDistance } from "./fit";
import { useCanvasDpr } from "./quality";

/* ------------------------------------------------------------
   FRAMING

   The rose is drawn in a fixed unit space and rendered into whatever box the
   sign-in layout gives it, so the camera is fitted to the canvas rather than
   a hand-picked distance (see ./fit and the framing test).
   ------------------------------------------------------------ */

/** Outer edge of the brass rim — the widest drawn point. */
export const COMPASS_RIM_RADIUS = 1.7;
/** The glow disc behind the rose. */
export const COMPASS_GLOW_RADIUS = 2.0;
/** Farthest drawn point, plus room for the tilt. */
export const COMPASS_FIT_RADIUS = COMPASS_GLOW_RADIUS + 0.15;

/* ------------------------------------------------------------
   ROSE GEOMETRY

   A rose point is a four-sided spike: long and narrow, with a short tail so
   the pinwheel closes on the centre. Two lengths make the star legible —
   long cardinals, short ordinals — the way a printed rose card reads.
   ------------------------------------------------------------ */

function spikeShape(length: number, width: number, tail: number): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(0, length);
  s.lineTo(width, width * 0.35);
  s.lineTo(0, -tail);
  s.lineTo(-width, width * 0.35);
  s.closePath();
  return s;
}

const EXTRUDE = {
  depth: 0.07,
  bevelEnabled: true,
  bevelSize: 0.015,
  bevelThickness: 0.015,
  bevelSegments: 1,
} as const;

/** Degrees → radians, and the bearing the needle settles on. */
function normalizeDegrees(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

interface RoseProps {
  /** Bearing the needle points at, in degrees. `null` → the needle free-runs. */
  bearing: number | null;
  /** Slowly turn the whole rose (the instrument idles). */
  spin: boolean;
  /** 0 → dormant, 1 → fully lit. Used while a session is being created. */
  intensity: number;
}

function CompassRoseScene({ bearing, spin, intensity }: RoseProps) {
  const root = useRef<THREE.Group>(null);
  const needle = useRef<THREE.Group>(null);
  const currentBearing = useRef(normalizeDegrees(bearing ?? 0));
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);

  const cardinal = useMemo(() => spikeShape(1.22, 0.15, 0.28), []);
  const ordinal = useMemo(() => spikeShape(0.86, 0.12, 0.24), []);
  const minor = useMemo(() => spikeShape(0.58, 0.09, 0.19), []);
  const north = useMemo(() => spikeShape(1.46, 0.11, 0), []);
  const south = useMemo(() => spikeShape(1.46, 0.11, 0), []);

  // Frame the rose to the canvas it was given.
  useLayoutEffect(() => {
    if (!size.width || !size.height) return;
    const cam = camera as THREE.PerspectiveCamera;
    cam.position.set(
      0,
      0,
      fitDistance({
        fovDeg: cam.fov,
        width: size.width,
        height: size.height,
        radius: COMPASS_FIT_RADIUS,
      }),
    );
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
  }, [camera, size.width, size.height]);

  useFrame((state, delta) => {
    const t = state.clock.getElapsedTime();

    if (root.current) {
      // The disc is tilted so the drawing has depth, and it breathes.
      root.current.rotation.x = -0.42 + Math.sin(t * 0.34) * 0.035;
      root.current.rotation.y = Math.sin(t * 0.22) * 0.09;
      root.current.rotation.z = spin ? t * 0.022 : 0;
    }

    if (needle.current) {
      if (bearing === null) {
        // Free-running: the needle drifts round the rose like an instrument
        // left on a table.
        currentBearing.current = (currentBearing.current + delta * 9) % 360;
        needle.current.rotation.z = -(currentBearing.current * Math.PI) / 180;
      } else {
        // The needle hunts to its bearing: it overshoots slightly and settles,
        // the way a real compass needle does when it is set down.
        const target = (normalizeDegrees(bearing) * Math.PI) / 180;
        let diff = target - currentBearing.current;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        currentBearing.current += diff * (1 - Math.exp(-3.2 * delta));
        needle.current.rotation.z = -currentBearing.current;
      }
    }

    if (root.current) {
      const glow = 0.55 + 0.45 * intensity;
      root.current.traverse((child) => {
        const mesh = child as THREE.Mesh;
        const material = mesh.material as THREE.MeshStandardMaterial | undefined;
        if (!material || !("emissiveIntensity" in material)) return;
        const base = (material.userData.baseEmissive as number | undefined) ?? 0.6;
        material.emissiveIntensity = base * glow;
      });
    }
  });

  const brass = (
    <meshStandardMaterial
      color="#C9A227"
      metalness={0.95}
      roughness={0.18}
      emissive="#3A2E0A"
      emissiveIntensity={0.42}
      userData={{ baseEmissive: 0.42 }}
    />
  );

  const ticks = useMemo(() => {
    return Array.from({ length: 72 }).map((_, i) => {
      const angle = (i / 72) * Math.PI * 2;
      const isMajor = i % 9 === 0;
      const isMinor = i % 3 === 0;
      const len = isMajor ? 0.14 : isMinor ? 0.08 : 0.045;
      const r = COMPASS_RIM_RADIUS - 0.09 - len / 2;
      return { angle, r, len, isMajor };
    });
  }, []);

  return (
    <group ref={root}>
      {/* glow disc behind the rose */}
      <mesh position={[0, 0, -0.35]}>
        <circleGeometry args={[COMPASS_GLOW_RADIUS, 64]} />
        <meshBasicMaterial color="#0E5C63" transparent opacity={0.32} />
      </mesh>

      {/* brass rim */}
      <mesh>
        <torusGeometry args={[COMPASS_RIM_RADIUS, 0.05, 16, 120]} />
        {brass}
      </mesh>
      <mesh position={[0, 0, -0.02]}>
        <torusGeometry args={[COMPASS_RIM_RADIUS - 0.16, 0.018, 10, 120]} />
        <meshStandardMaterial
          color="#8A6F1A"
          metalness={0.9}
          roughness={0.3}
          emissive="#3A2E0A"
          emissiveIntensity={0.3}
          userData={{ baseEmissive: 0.3 }}
        />
      </mesh>

      {/* graduated scale */}
      {ticks.map((tick, i) => (
        <mesh
          key={i}
          position={[Math.cos(tick.angle) * tick.r, Math.sin(tick.angle) * tick.r, 0.01]}
          rotation={[0, 0, tick.angle]}
        >
          <boxGeometry args={[tick.len, tick.isMajor ? 0.055 : 0.024, 0.03]} />
          <meshStandardMaterial
            color={tick.isMajor ? "#F6ECC9" : "#C9A227"}
            metalness={0.8}
            roughness={0.3}
            emissive="#5A4516"
            emissiveIntensity={0.5}
            userData={{ baseEmissive: 0.5 }}
          />
        </mesh>
      ))}

      {/* the rose itself — sixteen points on three lengths */}
      {[0, 90, 180, 270].map((deg) => (
        <mesh key={`c${deg}`} rotation={[0, 0, (deg * Math.PI) / 180]}>
          <extrudeGeometry args={[cardinal, EXTRUDE]} />
          <meshStandardMaterial
            color="#C9A227"
            metalness={0.9}
            roughness={0.22}
            emissive="#8A6F1A"
            emissiveIntensity={0.55}
            userData={{ baseEmissive: 0.55 }}
          />
        </mesh>
      ))}
      {[45, 135, 225, 315].map((deg) => (
        <mesh key={`o${deg}`} rotation={[0, 0, (deg * Math.PI) / 180]}>
          <extrudeGeometry args={[ordinal, EXTRUDE]} />
          <meshStandardMaterial
            color="#F6ECC9"
            metalness={0.75}
            roughness={0.3}
            emissive="#8A6F1A"
            emissiveIntensity={0.35}
            userData={{ baseEmissive: 0.35 }}
          />
        </mesh>
      ))}
      {[22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5].map((deg) => (
        <mesh key={`m${deg}`} rotation={[0, 0, (deg * Math.PI) / 180]}>
          <extrudeGeometry args={[minor, EXTRUDE]} />
          <meshStandardMaterial
            color="#169AA5"
            metalness={0.7}
            roughness={0.32}
            emissive="#0E5C63"
            emissiveIntensity={0.6}
            userData={{ baseEmissive: 0.6 }}
          />
        </mesh>
      ))}

      {/* dial face the rose sits on */}
      <mesh position={[0, 0, -0.06]}>
        <circleGeometry args={[COMPASS_RIM_RADIUS - 0.18, 96]} />
        <meshStandardMaterial
          color="#0B111C"
          metalness={0.45}
          roughness={0.72}
          transparent
          opacity={0.9}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* the needle — raised above the rose so it reads as the top plate */}
      <group ref={needle} position={[0, 0, 0.24]}>
        <mesh>
          <extrudeGeometry args={[north, EXTRUDE]} />
          <meshStandardMaterial
            color="#D9B445"
            metalness={1}
            roughness={0.1}
            emissive="#C9A227"
            emissiveIntensity={1.1}
            userData={{ baseEmissive: 1.1 }}
          />
        </mesh>
        <mesh rotation={[0, 0, Math.PI]}>
          <extrudeGeometry args={[south, EXTRUDE]} />
          <meshStandardMaterial
            color="#12767F"
            metalness={0.9}
            roughness={0.2}
            emissive="#0E5C63"
            emissiveIntensity={0.8}
            userData={{ baseEmissive: 0.8 }}
          />
        </mesh>
        {/* the collar the needle turns on */}
        <mesh position={[0, 0, 0.02]}>
          <torusGeometry args={[0.2, 0.028, 10, 48]} />
          <meshStandardMaterial
            color="#C9A227"
            metalness={0.95}
            roughness={0.16}
            emissive="#5A4516"
            emissiveIntensity={0.5}
            userData={{ baseEmissive: 0.5 }}
          />
        </mesh>
        {/* centre jewel */}
        <mesh position={[0, 0, 0.08]}>
          <sphereGeometry args={[0.085, 24, 24]} />
          <meshStandardMaterial
            color="#F6ECC9"
            metalness={1}
            roughness={0.08}
            emissive="#C9A227"
            emissiveIntensity={1.2}
            userData={{ baseEmissive: 1.2 }}
          />
        </mesh>
      </group>

      <Sparkles count={70} scale={4.4} size={1.5} speed={0.22} color="#169AA5" opacity={0.45} />
      <Sparkles count={26} scale={3} size={2.4} speed={0.12} color="#C9A227" opacity={0.35} />
    </group>
  );
}

/* ------------------------------------------------------------
   ERROR BOUNDARY — a WebGL failure must not take the sign-in page
   with it. The fallback is a CSS rose card, not an empty box.
   ------------------------------------------------------------ */

class CompassErrorBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  constructor(props: { children: ReactNode; fallback: ReactNode }) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn("3D compass error (non-fatal):", error);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function CompassCssFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center">
      <div
        className="ast-spin-slow aspect-square h-[74%] rounded-full"
        style={{
          background:
            "radial-gradient(circle at 32% 28%, rgba(22,154,165,0.30), rgba(11,17,28,0.75))",
          border: "2px solid rgba(201,162,39,0.42)",
          boxShadow: "0 0 0 6px rgba(22,154,165,0.10), 0 18px 50px rgba(0,0,0,0.45)",
        }}
      >
        <div
          className="m-[18%] aspect-square rounded-full"
          style={{
            background:
              "conic-gradient(from 0deg, rgba(201,162,39,0.42), transparent 40%, rgba(22,154,165,0.28) 70%, rgba(201,162,39,0.42))",
          }}
        />
      </div>
    </div>
  );
}

export interface CompassRose3DProps {
  /** Bearing in degrees; the needle settles on it. `null` → free-running. */
  bearing?: number | null;
  /** Idle rotation. */
  spin?: boolean;
  /** 0 → dormant, 1 → fully lit. */
  intensity?: number;
}

export function CompassRose3D({ bearing = null, spin = true, intensity = 1 }: CompassRose3DProps) {
  const dpr = useCanvasDpr();

  return (
    <CompassErrorBoundary fallback={<CompassCssFallback />}>
      <Canvas
        camera={{ position: [0, 0, 6], fov: 40 }}
        dpr={dpr}
        performance={{ min: 0.5 }}
        gl={{ antialias: true, alpha: true }}
        style={{ background: "transparent" }}
      >
        <ambientLight intensity={0.42} />
        <hemisphereLight args={["#F6ECC9", "#0B111C", 0.35]} />
        <directionalLight position={[4, 6, 6]} intensity={1.15} color="#F6ECC9" />
        <pointLight position={[0, 0, 3]} intensity={0.85} color="#169AA5" />
        <pointLight position={[3, 2, 2]} intensity={0.7} color="#C9A227" />
        <CompassRoseScene bearing={bearing} spin={spin} intensity={intensity} />
      </Canvas>
    </CompassErrorBoundary>
  );
}
