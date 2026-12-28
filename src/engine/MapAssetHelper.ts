import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import type { TrimeshColliderData } from './types';
import type { InstanceTransform } from './CityBuilder';

const DRACO_DECODER_URL = `${import.meta.env.BASE_URL}draco/`;
const GLB_MAGIC = 0x46546c67; // "glTF" little-endian

const TEXTURE_KEYS = [
  'map',
  'emissiveMap',
  'roughnessMap',
  'metalnessMap',
  'normalMap',
  'bumpMap',
  'aoMap',
  'alphaMap',
  'lightMap',
  'envMap',
  'specularMap',
  'specularIntensityMap',
  'specularColorMap',
  'clearcoatMap',
  'clearcoatRoughnessMap',
  'clearcoatNormalMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'transmissionMap',
  'thicknessMap',
  'iridescenceMap',
  'anisotropyMap',
] as const;

function isValidGlbBuffer(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 12) return false;
  return new DataView(buf).getUint32(0, true) === GLB_MAGIC;
}

export function disposeMaterialAndTextures(mat: THREE.Material): void {
  const rec = mat as unknown as Record<string, unknown>;
  for (const key of TEXTURE_KEYS) {
    const val = rec[key];
    if (val instanceof THREE.Texture) {
      val.dispose();
    }
  }
  mat.dispose();
}

export interface GlbAssetPool {
  load: (url: string, snapBottom?: boolean) => Promise<THREE.Group | null>;
  trackClonedMaterial: <T extends THREE.Material>(m: T) => T;
  dispose: () => void;
}

/**
 * Shared GLTF + Draco asset loader pool for procedural tactical maps.
 * Returns null cleanly on any missing/corrupt asset so callers can invoke procedural fallbacks.
 */
export function createGlbAssetPool(): GlbAssetPool {
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(DRACO_DECODER_URL);
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  const trackedGeos = new Set<THREE.BufferGeometry>();
  const trackedMats = new Set<THREE.Material>();

  const trackTemplate = (root: THREE.Object3D): void => {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.geometry) {
        trackedGeos.add(obj.geometry);
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        trackedMats.add(m);
        if (m instanceof THREE.MeshStandardMaterial) {
          m.envMapIntensity = Math.max(m.envMapIntensity ?? 0, 0.9);
        }
      }
    });
  };

  const load = async (url: string, snapBottom = false): Promise<THREE.Group | null> => {
    try {
      const response = await fetch(url, { method: 'GET' });
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      if (!response.ok || contentType.includes('text/html')) {
        return null;
      }
      const buffer = await response.arrayBuffer();
      if (!isValidGlbBuffer(buffer)) {
        return null;
      }
      const gltf = await gltfLoader.parseAsync(buffer, '');
      const root = gltf.scene;
      root.updateMatrixWorld(true);

      if (snapBottom) {
        const box = new THREE.Box3().setFromObject(root);
        if (!box.isEmpty() && Number.isFinite(box.min.y)) {
          root.position.y -= box.min.y;
          root.updateMatrixWorld(true);
        }
      }

      trackTemplate(root);
      return root;
    } catch {
      return null;
    }
  };

  const trackClonedMaterial = <T extends THREE.Material>(m: T): T => {
    trackedMats.add(m);
    return m;
  };

  const dispose = (): void => {
    for (const g of trackedGeos) {
      g.dispose();
    }
    trackedGeos.clear();

    for (const m of trackedMats) {
      disposeMaterialAndTextures(m);
    }
    trackedMats.clear();

    dracoLoader.dispose();
  };

  return { load, trackClonedMaterial, dispose };
}

/**
 * Clones a loaded GLB template into the scene at a specified transform and registers its meshes
 * so visual quality / shadow toggles update them uniformly.
 */
export function placeHeroGlb(
  template: THREE.Group,
  pos: { x: number; y: number; z: number },
  rotY: number,
  scale: number | { x: number; y: number; z: number },
  parent: THREE.Object3D,
  meshTracker: THREE.Mesh[],
  castShadow = true,
  receiveShadow = true
): THREE.Group {
  const clone = template.clone(true);
  clone.position.set(pos.x, pos.y, pos.z);
  clone.rotation.set(0, rotY, 0);
  if (typeof scale === 'number') {
    clone.scale.setScalar(scale);
  } else {
    clone.scale.set(scale.x, scale.y, scale.z);
  }
  clone.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = castShadow;
      obj.receiveShadow = receiveShadow;
      meshTracker.push(obj);
    }
  });
  parent.add(clone);
  return clone;
}

/**
 * Builds one or more THREE.InstancedMesh objects from a multi-mesh GLB template,
 * preserving each sub-mesh's local transform relative to the template root.
 */
export function createInstancedMeshesFromGlb(
  template: THREE.Group,
  items: InstanceTransform[],
  castShadow: boolean,
  receiveShadow: boolean,
  cloneMaterialsForColor = false,
  pool?: GlbAssetPool
): THREE.InstancedMesh[] {
  if (items.length === 0) return [];

  template.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(template.matrixWorld).invert();
  const subParts: Array<{
    geometry: THREE.BufferGeometry;
    material: THREE.Material;
    localMatrix: THREE.Matrix4;
  }> = [];

  template.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geometry = obj.geometry as THREE.BufferGeometry | undefined;
    if (!geometry) return;
    const matRaw = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!matRaw) return;
    const localMatrix = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
    subParts.push({ geometry, material: matRaw, localMatrix });
  });

  if (subParts.length === 0) return [];

  const dummy = new THREE.Object3D();
  const instMatrix = new THREE.Matrix4();
  const result: THREE.InstancedMesh[] = [];
  const hasAnyColor = items.some((it) => it.color !== undefined);
  const white = new THREE.Color(0xffffff);

  for (const part of subParts) {
    let mat = part.material;
    if (cloneMaterialsForColor && hasAnyColor) {
      mat = part.material.clone();
      if (mat instanceof THREE.MeshStandardMaterial) {
        mat.color.setHex(0xffffff);
        mat.vertexColors = false;
      }
      if (pool) {
        pool.trackClonedMaterial(mat);
      }
    }

    const instMesh = new THREE.InstancedMesh(part.geometry, mat, items.length);
    instMesh.castShadow = castShadow;
    instMesh.receiveShadow = receiveShadow;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(0, it.ry ?? 0, 0);
      dummy.scale.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
      dummy.updateMatrix();
      instMatrix.multiplyMatrices(dummy.matrix, part.localMatrix);
      instMesh.setMatrixAt(i, instMatrix);

      if (hasAnyColor) {
        instMesh.setColorAt(i, it.color ?? white);
      }
    }

    instMesh.instanceMatrix.needsUpdate = true;
    if (instMesh.instanceColor) {
      instMesh.instanceColor.needsUpdate = true;
    }
    instMesh.computeBoundingSphere();
    result.push(instMesh);
  }

  return result;
}

/**
 * Samples terrain elevation across a rotated rectangular footprint (center, 4 corners, 4 edge midpoints)
 * so rocks, trees, and structures placed on slopes never float on the downhill side.
 */
export function sampleFootprintElevation(
  x: number,
  z: number,
  halfW: number,
  halfD: number,
  rotY: number,
  sampleHeight: (wx: number, wz: number) => number
): { centerY: number; minY: number; maxY: number; spanY: number } {
  const cos = Math.cos(rotY);
  const sin = Math.sin(rotY);
  const centerY = sampleHeight(x, z);
  let minY = centerY;
  let maxY = centerY;

  const offsets: ReadonlyArray<[number, number]> = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [-halfW, halfD],
    [halfW, halfD],
    [-halfW, 0],
    [halfW, 0],
    [0, -halfD],
    [0, halfD],
  ];

  for (let i = 0; i < offsets.length; i++) {
    const [lx, lz] = offsets[i];
    const wx = x + lx * cos + lz * sin;
    const wz = z - lx * sin + lz * cos;
    const h = sampleHeight(wx, wz);
    if (h < minY) minY = h;
    if (h > maxY) maxY = h;
  }

  return { centerY, minY, maxY, spanY: maxY - minY };
}

/**
 * Generates a compact static Rapier trimesh collider from a continuous heightfield function.
 */
export function buildHeightfieldTrimesh(
  width: number,
  depth: number,
  segX: number,
  segZ: number,
  sampleHeight: (x: number, z: number) => number,
  offsetX = 0,
  offsetZ = 0
): TrimeshColliderData {
  const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  geo.rotateX(-Math.PI / 2);

  const posAttr = geo.getAttribute('position');
  const vertices = new Float32Array(posAttr.count * 3);
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i) + offsetX;
    const vz = posAttr.getZ(i) + offsetZ;
    const vy = sampleHeight(vx, vz);
    const o = i * 3;
    vertices[o] = vx;
    vertices[o + 1] = vy;
    vertices[o + 2] = vz;
  }

  let indices: Uint32Array;
  if (geo.index) {
    indices = new Uint32Array(geo.index.count);
    for (let i = 0; i < geo.index.count; i++) {
      indices[i] = geo.index.getX(i);
    }
  } else {
    indices = new Uint32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) {
      indices[i] = i;
    }
  }

  geo.dispose();
  return { vertices, indices };
}
