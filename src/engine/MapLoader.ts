import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import {
  PRESET_MAPS,
  type MapBuildResult,
  type MapSource,
  type MapVisualSettings,
  type TrimeshColliderData,
} from './types';
import {
  buildProceduralMap,
  createMapAtmosphere,
} from './CityBuilder';
import { buildHakkariMountainsMap } from './HakkariMountainsBuilder';
import { buildNavalPortMap } from './NavalPortBuilder';

const DRACO_DECODER_URL = `${import.meta.env.BASE_URL}draco/`;
const GLB_MAGIC = 0x46546c67; // "glTF" little-endian

function isValidGlbBuffer(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 12) return false;
  const view = new DataView(buf);
  return view.getUint32(0, true) === GLB_MAGIC;
}

function getFileExtension(filename: string): string {
  const lower = filename.toLowerCase().trim();
  const idx = lower.lastIndexOf('.');
  return idx >= 0 ? lower.slice(idx) : '';
}

function disposeMaterialAndTextures(mat: THREE.Material): void {
  const rec = mat as unknown as Record<string, unknown>;
  const textureKeys = [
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
  ];
  for (const key of textureKeys) {
    const val = rec[key];
    if (val instanceof THREE.Texture) {
      val.dispose();
    }
  }
  mat.dispose();
}

function extractTrimeshColliders(modelRoot: THREE.Object3D): TrimeshColliderData[] {
  modelRoot.updateMatrixWorld(true);
  const trimeshes: TrimeshColliderData[] = [];
  const tmpVec = new THREE.Vector3();

  modelRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geometry = obj.geometry as THREE.BufferGeometry | undefined;
    if (!geometry) return;

    const posAttr = geometry.getAttribute('position');
    if (!posAttr || posAttr.count < 3) return;

    const vertexCount = posAttr.count;
    const vertices = new Float32Array(vertexCount * 3);
    const matWorld = obj.matrixWorld;

    for (let i = 0; i < vertexCount; i++) {
      tmpVec.fromBufferAttribute(posAttr, i).applyMatrix4(matWorld);
      const offset = i * 3;
      vertices[offset] = tmpVec.x;
      vertices[offset + 1] = tmpVec.y;
      vertices[offset + 2] = tmpVec.z;
    }

    let indices: Uint32Array;
    if (geometry.index) {
      const idxAttr = geometry.index;
      const triCount = Math.floor(idxAttr.count / 3);
      if (triCount < 1) return;
      const usableCount = triCount * 3;
      indices = new Uint32Array(usableCount);
      for (let i = 0; i < usableCount; i++) {
        indices[i] = idxAttr.getX(i);
      }
    } else {
      const triCount = Math.floor(vertexCount / 3);
      if (triCount < 1) return;
      const usableCount = triCount * 3;
      indices = new Uint32Array(usableCount);
      for (let i = 0; i < usableCount; i++) {
        indices[i] = i;
      }
    }

    if (vertices.length >= 9 && indices.length >= 3) {
      trimeshes.push({ vertices, indices });
    }
  });

  return trimeshes;
}

function computeSmartSpawnPoint(
  modelMeshes: THREE.Mesh[],
  box: THREE.Box3,
  spawnHeightOffset: number
): { x: number; y: number; z: number } {
  const offset = Math.max(0, Number.isFinite(spawnHeightOffset) ? spawnHeightOffset : 0);

  if (box.isEmpty() || !Number.isFinite(box.max.y)) {
    return { x: 0, y: 12 + offset, z: 0 };
  }

  const rayStartY = box.max.y + 50;
  const downDir = new THREE.Vector3(0, -1, 0);
  const origin = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();

  const highestHitAt = (x: number, z: number): number | null => {
    origin.set(x, rayStartY, z);
    raycaster.set(origin, downDir);
    const hits = raycaster.intersectObjects(modelMeshes, false);
    if (hits.length === 0) return null;
    let maxY = -Infinity;
    for (const hit of hits) {
      if (Number.isFinite(hit.point.y) && hit.point.y > maxY) {
        maxY = hit.point.y;
      }
    }
    return Number.isFinite(maxY) ? maxY : null;
  };

  // 1. Try direct center (0, 0) first
  const centerHitY = highestHitAt(0, 0);
  if (centerHitY !== null) {
    return { x: 0, y: centerHitY + 4 + offset, z: 0 };
  }

  // 2. Center missed (e.g. hollow courtyard/ring) — probe surrounding cardinal & diagonal grid
  const size = new THREE.Vector3();
  box.getSize(size);
  const fractions = [0.1, 0.2, 0.35];
  const dirs: ReadonlyArray<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ];

  let bestX = 0;
  let bestZ = 0;
  let bestY = -Infinity;

  for (const frac of fractions) {
    for (const [dx, dz] of dirs) {
      const px = dx * size.x * frac;
      const pz = dz * size.z * frac;
      const hitY = highestHitAt(px, pz);
      if (hitY !== null && hitY > bestY) {
        bestY = hitY;
        bestX = px;
        bestZ = pz;
      }
    }
  }

  if (Number.isFinite(bestY)) {
    return { x: bestX, y: bestY + 4 + offset, z: bestZ };
  }

  // 3. Fallback if no ray hit any mesh surface
  return { x: 0, y: box.max.y + 5 + offset, z: 0 };
}

function finalizeLoadedModel(
  scene: THREE.Scene,
  modelRoot: THREE.Object3D,
  mapName: string,
  scale: number,
  spawnHeightOffset: number,
  isObj: boolean,
  visual: MapVisualSettings,
  dracoLoader: DRACOLoader | null
): MapBuildResult {
  const root = new THREE.Group();
  root.name = `LoadedMap_${mapName}`;
  scene.add(root);

  const atmosphere = createMapAtmosphere(scene, root, visual);

  const groundColorForPreset = (preset: MapVisualSettings['lightingPreset']): number => {
    switch (preset) {
      case 'daylight':
        return 0x394454;
      case 'overcast':
        return 0x454f5e;
      case 'night':
        return 0x0b101c;
      case 'sunset':
      default:
        return 0x181724;
    }
  };

  // Subtle reflective ground plane at y = -0.02 beneath the loaded 3D map
  const groundGeo = new THREE.PlaneGeometry(2400, 2400);
  const groundMat = new THREE.MeshStandardMaterial({
    color: groundColorForPreset(visual.lightingPreset),
    roughness: 0.72,
    metalness: 0.16,
    envMapIntensity: 0.85,
  });
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.position.y = -0.02;
  groundMesh.receiveShadow = true;
  root.add(groundMesh);

  // Apply uniform scale (clamped 0.1..10)
  const clampedScale = THREE.MathUtils.clamp(scale, 0.1, 10);
  modelRoot.scale.multiplyScalar(clampedScale);
  modelRoot.updateMatrixWorld(true);

  // Compute bounding box, center X/Z around 0 and ground min.y === 0
  const box = new THREE.Box3().setFromObject(modelRoot);
  if (!box.isEmpty()) {
    const center = new THREE.Vector3();
    box.getCenter(center);
    modelRoot.position.x -= center.x;
    modelRoot.position.z -= center.z;
    modelRoot.position.y -= box.min.y;
    modelRoot.updateMatrixWorld(true);
    box.setFromObject(modelRoot);
  }

  // Track loaded meshes for shadow updates, IBL envMapIntensity, & fallback PBR material on OBJ
  const fallbackPbrMat = isObj
    ? new THREE.MeshStandardMaterial({
        color: 0x8b95a8,
        roughness: 0.72,
        metalness: 0.2,
        envMapIntensity: 0.95,
      })
    : null;

  const modelMeshes: THREE.Mesh[] = [];
  modelRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = visual.shadowsEnabled && visual.lightingPreset !== 'overcast';
    obj.receiveShadow = true;
    modelMeshes.push(obj);

    if (isObj && fallbackPbrMat) {
      const mat = obj.material;
      if (
        !mat ||
        (Array.isArray(mat) && mat.length === 0) ||
        mat instanceof THREE.MeshBasicMaterial
      ) {
        obj.material = fallbackPbrMat;
      }
    }

    // Ensure PBR materials receive clean IBL environment reflections so custom models never look dark
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m instanceof THREE.MeshStandardMaterial) {
        m.envMapIntensity = Math.max(m.envMapIntensity ?? 0, 0.9);
      }
    }
  });

  root.add(modelRoot);

  // Extract Rapier static trimesh colliders from world-transformed mesh geometry
  const trimeshColliders = extractTrimeshColliders(modelRoot);

  // Smart downward raycast spawn point clear of the loaded model surface + optional user offset
  const spawnPoint = computeSmartSpawnPoint(modelMeshes, box, spawnHeightOffset);

  const setVisualSettings = (opts: MapVisualSettings) => {
    atmosphere.applyVisualSettings(opts);
    groundMat.color.setHex(groundColorForPreset(opts.lightingPreset));
    const allowMeshShadows = opts.shadowsEnabled && opts.lightingPreset !== 'overcast';
    for (const mesh of modelMeshes) {
      mesh.castShadow = allowMeshShadows;
      mesh.receiveShadow = true;
    }
  };

  const update = (dt: number, focusPos?: { x: number; y: number; z: number }) => {
    atmosphere.update(dt, focusPos);
  };

  const dispose = () => {
    scene.remove(root);
    atmosphere.dispose();
    groundGeo.dispose();
    groundMat.dispose();

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();

    modelRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.geometry && !disposedGeos.has(obj.geometry)) {
        disposedGeos.add(obj.geometry);
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m && !disposedMats.has(m)) {
          disposedMats.add(m);
          disposeMaterialAndTextures(m);
        }
      }
    });

    if (fallbackPbrMat && !disposedMats.has(fallbackPbrMat)) {
      fallbackPbrMat.dispose();
    }
    if (dracoLoader) {
      dracoLoader.dispose();
    }
  };

  return {
    name: mapName,
    boxColliders: [],
    trimeshColliders,
    spawnPoint,
    setVisualSettings,
    update,
    dispose,
  };
}

function createConfiguredGltfLoader(): {
  gltfLoader: GLTFLoader;
  dracoLoader: DRACOLoader;
} {
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(DRACO_DECODER_URL);
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);
  return { gltfLoader, dracoLoader };
}

export async function loadMap(
  scene: THREE.Scene,
  source: MapSource,
  visual: MapVisualSettings
): Promise<MapBuildResult> {
  // 1. Preset map: probe /maps/mapX.glb safely; fall back cleanly to procedural map if absent
  if (source.kind === 'preset') {
    const presetInfo = PRESET_MAPS.find((m) => m.id === source.id);
    const url = presetInfo?.url ?? `${import.meta.env.BASE_URL}maps/${source.id}.glb`;
    const mapName = presetInfo?.name ?? source.id;

    if (source.id === 'hakkari_mountains') {
      return await buildHakkariMountainsMap(scene, mapName, visual);
    }
    if (source.id === 'naval_port') {
      return await buildNavalPortMap(scene, mapName, visual);
    }

    try {
      const response = await fetch(url, { method: 'GET' });
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

      if (response.ok && !contentType.includes('text/html')) {
        const buffer = await response.arrayBuffer();
        if (isValidGlbBuffer(buffer)) {
          const { gltfLoader, dracoLoader } = createConfiguredGltfLoader();
          try {
            const gltf = await gltfLoader.parseAsync(buffer, '');
            return finalizeLoadedModel(
              scene,
              gltf.scene,
              mapName,
              1.0,
              0,
              false,
              visual,
              dracoLoader
            );
          } catch {
            dracoLoader.dispose();
          }
        }
      }
    } catch {
      // Missing or unreachable preset GLB — silently fall back to procedural map
    }

    return buildProceduralMap(scene, source.id, visual);
  }

  // 2. Custom user-uploaded 3D map (.glb, .gltf, .fbx, .obj)
  const ext = getFileExtension(source.file.name);
  const supported = new Set(['.glb', '.gltf', '.fbx', '.obj']);
  if (!supported.has(ext)) {
    throw new Error(
      `Desteklenmeyen harita formatı "${ext || source.file.name}". Lütfen .glb, .gltf, .fbx veya .obj seçin.`
    );
  }

  const objectUrl = URL.createObjectURL(source.file);
  let dracoLoader: DRACOLoader | null = null;

  try {
    let modelRoot: THREE.Object3D;

    if (ext === '.glb' || ext === '.gltf') {
      const pair = createConfiguredGltfLoader();
      dracoLoader = pair.dracoLoader;
      const gltf = await pair.gltfLoader.loadAsync(objectUrl);
      modelRoot = gltf.scene;
    } else if (ext === '.fbx') {
      const fbxLoader = new FBXLoader();
      modelRoot = await fbxLoader.loadAsync(objectUrl);
    } else {
      const objLoader = new OBJLoader();
      modelRoot = await objLoader.loadAsync(objectUrl);
    }

    const displayName = source.name.trim() || source.file.name;
    const spawnOffset = Math.max(0, source.spawnHeightOffset ?? 0);
    return finalizeLoadedModel(
      scene,
      modelRoot,
      displayName,
      source.scale,
      spawnOffset,
      ext === '.obj',
      visual,
      dracoLoader
    );
  } catch (err) {
    if (dracoLoader) {
      dracoLoader.dispose();
    }
    throw err;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
