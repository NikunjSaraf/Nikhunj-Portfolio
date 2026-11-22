import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { getStage } from '@/lib/stage';

/**
 * The background is the navigation surface.
 *
 * Rather than a decorative loop, the camera has a station per section and
 * flies between them as the visitor moves. That is what makes the site feel
 * like somewhere you travel through instead of a page you scroll: the
 * movement in the background is not ambient, it is a response.
 *
 * Still cheap: one points draw call, one wireframe, dpr capped at 1.5, and
 * nothing animates at all if the OS asks for reduced motion.
 */

const COUNT = 3400;
const RADIUS = 9;

/** Camera stations: boot, lens picker, then one per rail. */
const STATIONS: Array<[number, number, number]> = [
  [0, 0, 26], // boot — far out, field barely visible
  [0, 0, 15], // lens picker
  [0, 0, 11], // hero / console
  [5.5, 1.2, 8], // rail 1
  [-5, -1.6, 7.5], // rail 2
  [3.5, -2.4, 9], // rail 3
  [-4.5, 2.2, 8.5], // rail 4
  [0, 0, 13], // outro — pull back out
];

function Field({ reduced }: { reduced: boolean }) {
  const points = useRef<THREE.Points>(null);
  const core = useRef<THREE.Mesh>(null);
  const shell = useRef<THREE.Mesh>(null);

  const { positions, colors, seeds } = useMemo(() => {
    const positions = new Float32Array(COUNT * 3);
    const colors = new Float32Array(COUNT * 3);
    const seeds = new Float32Array(COUNT);

    const accent = new THREE.Color('#5b8cff');
    const mint = new THREE.Color('#3ee8c4');
    const violet = new THREE.Color('#a583ff');
    const c = new THREE.Color();

    for (let i = 0; i < COUNT; i += 1) {
      const r = RADIUS * Math.cbrt(Math.random());
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);

      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.62;
      positions[i * 3 + 2] = r * Math.cos(phi);
      seeds[i] = Math.random();

      const t = Math.random();
      c.copy(accent).lerp(t > 0.76 ? violet : mint, t * 0.5);
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    return { positions, colors, seeds };
  }, []);

  useFrame((state, delta) => {
    if (reduced) return;
    const t = state.clock.elapsedTime;

    if (points.current) {
      points.current.rotation.y += delta * 0.028;
      points.current.rotation.x = Math.sin(t * 0.1) * 0.1;
    }
    if (core.current) {
      core.current.rotation.y -= delta * 0.07;
      core.current.rotation.z += delta * 0.018;
      // A slow breath, so the core never looks frozen between sections.
      const s = 1 + Math.sin(t * 0.55) * 0.035;
      core.current.scale.setScalar(s);
    }
    if (shell.current) {
      shell.current.rotation.y += delta * 0.045;
      shell.current.rotation.x -= delta * 0.012;
    }
  });

  return (
    <group>
      <points ref={points}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[positions, 3]} />
          <bufferAttribute attach="attributes-color" args={[colors, 3]} />
          <bufferAttribute attach="attributes-aSeed" args={[seeds, 1]} />
        </bufferGeometry>
        <pointsMaterial
          size={0.03}
          vertexColors
          transparent
          opacity={0.9}
          sizeAttenuation
          depthWrite={false}
          blending={THREE.AdditiveBlending}
        />
      </points>

      <mesh ref={core}>
        <icosahedronGeometry args={[2.9, 1]} />
        <meshBasicMaterial color="#5b8cff" wireframe transparent opacity={0.1} depthWrite={false} />
      </mesh>

      <mesh ref={shell}>
        <icosahedronGeometry args={[5.4, 0]} />
        <meshBasicMaterial
          color="#a583ff"
          wireframe
          transparent
          opacity={0.05}
          depthWrite={false}
        />
      </mesh>
    </group>
  );
}

/**
 * Flies the camera to the active station.
 *
 * Damped interpolation rather than a tween: sections can change faster than an
 * animation finishes (a fast scroll, a nav click mid-flight) and a tween would
 * have to be cancelled and restarted. Damping just redirects.
 */
function Flight({ reduced }: { reduced: boolean }) {
  const target = useRef(new THREE.Vector3(...STATIONS[0]!));
  const pointer = useRef(new THREE.Vector2());

  useFrame((state, delta) => {
    const { focus } = getStage();
    const station = STATIONS[Math.min(focus, STATIONS.length - 1)] ?? STATIONS[2]!;
    target.current.set(...station);

    const { camera } = state;
    if (reduced) {
      camera.position.copy(target.current);
      camera.lookAt(0, 0, 0);
      return;
    }

    // Frame-rate independent damping: the same feel at 60 and 120Hz.
    const k = 1 - Math.pow(0.0015, delta);
    camera.position.lerp(target.current, k);

    pointer.current.lerp(state.pointer, 1 - Math.pow(0.02, delta));
    camera.position.x += pointer.current.x * 0.5;
    camera.position.y += pointer.current.y * 0.3;
    camera.lookAt(0, 0, 0);
  });

  return null;
}

export function Scene() {
  const reduced =
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return (
    <div className="scene" aria-hidden="true">
      <Canvas
        camera={{ position: STATIONS[0], fov: 58 }}
        dpr={[1, 1.5]}
        gl={{ antialias: true, powerPreference: 'low-power' }}
      >
        <Field reduced={reduced} />
        <Flight reduced={reduced} />
      </Canvas>
      <div className="scene-vignette" />
    </div>
  );
}
