import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * The background. A slowly rotating point cloud with a wireframe core.
 *
 * Deliberately restrained: it sits behind the content at low opacity, uses a
 * single draw call for the particles, and caps the device pixel ratio at 1.5.
 * A portfolio that drains a laptop battery to look impressive has made the
 * wrong trade.
 */

const COUNT = 2200;
const RADIUS = 7;

function Particles() {
  const ref = useRef<THREE.Points>(null);

  const { positions, colors } = useMemo(() => {
    const positions = new Float32Array(COUNT * 3);
    const colors = new Float32Array(COUNT * 3);

    const accent = new THREE.Color('#4d9fff');
    const cyan = new THREE.Color('#38e1d4');
    const violet = new THREE.Color('#9d7bff');
    const mixed = new THREE.Color();

    for (let i = 0; i < COUNT; i += 1) {
      // Even distribution through the volume of a sphere: cube-rooting the
      // random radius stops everything bunching at the centre.
      const r = RADIUS * Math.cbrt(Math.random());
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);

      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.6;
      positions[i * 3 + 2] = r * Math.cos(phi);

      const t = Math.random();
      mixed.copy(accent).lerp(t > 0.7 ? violet : cyan, t * 0.55);
      colors[i * 3] = mixed.r;
      colors[i * 3 + 1] = mixed.g;
      colors[i * 3 + 2] = mixed.b;
    }
    return { positions, colors };
  }, []);

  useFrame((state, delta) => {
    if (!ref.current) return;
    ref.current.rotation.y += delta * 0.035;
    ref.current.rotation.x = Math.sin(state.clock.elapsedTime * 0.12) * 0.12;
  });

  return (
    <points ref={ref}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-color" args={[colors, 3]} />
      </bufferGeometry>
      <pointsMaterial
        size={0.032}
        vertexColors
        transparent
        opacity={0.85}
        sizeAttenuation
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
}

function Core() {
  const ref = useRef<THREE.Mesh>(null);
  useFrame((_, delta) => {
    if (!ref.current) return;
    ref.current.rotation.y -= delta * 0.08;
    ref.current.rotation.z += delta * 0.02;
  });
  return (
    <mesh ref={ref}>
      <icosahedronGeometry args={[2.6, 1]} />
      <meshBasicMaterial color="#4d9fff" wireframe transparent opacity={0.12} depthWrite={false} />
    </mesh>
  );
}

/** Nudges the camera toward the pointer. Subtle enough to feel like parallax. */
function PointerParallax() {
  useFrame((state) => {
    const { camera, pointer } = state;
    camera.position.x += (pointer.x * 0.9 - camera.position.x) * 0.02;
    camera.position.y += (pointer.y * 0.5 - camera.position.y) * 0.02;
    camera.lookAt(0, 0, 0);
  });
  return null;
}

export function Scene() {
  // Respect the OS setting: no animation loop at all if motion is reduced.
  const reduced =
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return (
    <div className="scene" aria-hidden="true">
      <Canvas
        camera={{ position: [0, 0, 11], fov: 55 }}
        dpr={[1, 1.5]}
        frameloop={reduced ? 'demand' : 'always'}
        gl={{ antialias: true, powerPreference: 'low-power' }}
      >
        <Particles />
        <Core />
        {!reduced && <PointerParallax />}
      </Canvas>
      <div className="scene-vignette" />
    </div>
  );
}
