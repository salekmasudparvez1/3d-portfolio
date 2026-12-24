import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PROJECTS, TECH_NODES } from '../data';
import type { ProjectData, TechCategory, TechNodeData } from '../types';

export interface InteractiveTechNode {
  data: TechNodeData;
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  frameMat: THREE.MeshStandardMaterial;
  faceMat: THREE.MeshBasicMaterial;
  baseLocalPos: THREE.Vector3;
  orbitAngle: number;
  orbitRadius: number;
  orbitHeight: number;
  orbitSpeed: number;
  hoverAmount: number;
}

export interface InteractiveProjectCard {
  data: ProjectData;
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  frameMat: THREE.MeshStandardMaterial;
  basePos: THREE.Vector3;
  baseRotY: number;
  hoverAmount: number;
}

export interface NeuralWorld {
  scene: THREE.Scene;
  techNodes: InteractiveTechNode[];
  projectCards: InteractiveProjectCard[];
  interactiveMeshes: THREE.Object3D[];
  update(dt: number, elapsed: number, pointerNdc: THREE.Vector2, activeCategory: TechCategory | 'all', hoveredId: string | null): void;
  setContactPulseBoost(boost: number): void;
  textures: THREE.Texture[];
  dispose(): void;
}

function createTechBadgeTexture(node: TechNodeData): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 176;
  const ctx = canvas.getContext('2d')!;

  // Dark glass fill
  const grad = ctx.createLinearGradient(0, 0, 512, 176);
  grad.addColorStop(0, 'rgba(7, 16, 34, 0.94)');
  grad.addColorStop(1, 'rgba(4, 10, 24, 0.96)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 176);

  // Subtle scanlines
  ctx.fillStyle = 'rgba(0, 240, 255, 0.035)';
  for (let y = 0; y < 176; y += 6) {
    ctx.fillRect(0, y, 512, 2);
  }

  // Left accent bar
  ctx.fillStyle = node.color;
  ctx.fillRect(0, 0, 12, 176);

  // Border frame
  ctx.strokeStyle = node.color;
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 508, 172);

  // Category label
  ctx.font = '600 22px "Space Mono", monospace';
  ctx.fillStyle = node.color;
  ctx.textBaseline = 'top';
  ctx.fillText(node.categoryLabel.toUpperCase(), 32, 26);

  // Tech name
  ctx.font = '700 48px "Chakra Petch", sans-serif';
  ctx.fillStyle = '#eef8ff';
  ctx.fillText(node.name, 32, 68);

  // Status dot on right
  ctx.beginPath();
  ctx.arc(472, 38, 8, 0, Math.PI * 2);
  ctx.fillStyle = node.color;
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createProjectCardTexture(project: ProjectData): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 840;
  const ctx = canvas.getContext('2d')!;

  // Holographic obsidian gradient
  const grad = ctx.createLinearGradient(0, 0, 640, 840);
  grad.addColorStop(0, '#071226');
  grad.addColorStop(0.5, '#050c1a');
  grad.addColorStop(1, '#08172e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 640, 840);

  // Subtle grid pattern
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.06)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= 640; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 840);
    ctx.stroke();
  }
  for (let y = 0; y <= 840; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(640, y);
    ctx.stroke();
  }

  // Top luminous header bar
  const topBar = ctx.createLinearGradient(0, 0, 640, 0);
  topBar.addColorStop(0, project.accentColor);
  topBar.addColorStop(1, '#0066ff');
  ctx.fillStyle = topBar;
  ctx.fillRect(0, 0, 640, 12);

  // Outer border
  ctx.strokeStyle = project.accentColor;
  ctx.lineWidth = 5;
  ctx.strokeRect(10, 10, 620, 820);

  // Category pill
  ctx.fillStyle = 'rgba(0, 240, 255, 0.14)';
  ctx.fillRect(36, 46, 260, 42);
  ctx.strokeStyle = project.accentColor;
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 46, 260, 42);
  ctx.font = '700 20px "Space Mono", monospace';
  ctx.fillStyle = project.accentColor;
  ctx.textBaseline = 'middle';
  ctx.fillText(project.category, 52, 67);

  // Decorative circuit graphic banner
  ctx.fillStyle = 'rgba(0, 102, 255, 0.12)';
  ctx.fillRect(36, 114, 568, 160);
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 114, 568, 160);

  // Draw stylized node network inside banner
  const pts: [number, number][] = [
    [95, 195],
    [195, 152],
    [225, 232],
    [335, 175],
    [430, 230],
    [480, 155],
    [550, 200],
  ];
  ctx.strokeStyle = project.accentColor;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  for (let i = 0; i < pts.length - 1; i++) {
    ctx.moveTo(pts[i][0], pts[i][1]);
    ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
  }
  ctx.moveTo(pts[1][0], pts[1][1]);
  ctx.lineTo(pts[3][0], pts[3][1]);
  ctx.moveTo(pts[2][0], pts[2][1]);
  ctx.lineTo(pts[4][0], pts[4][1]);
  ctx.stroke();

  for (const [px, py] of pts) {
    ctx.beginPath();
    ctx.arc(px, py, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#071226';
    ctx.fill();
    ctx.strokeStyle = project.accentColor;
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  // Title (word-wrapped cleanly)
  ctx.font = '700 40px "Chakra Petch", sans-serif';
  ctx.fillStyle = '#f2f9ff';
  ctx.textBaseline = 'top';
  const words = project.title.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > 560) {
      lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  let y = 304;
  for (const line of lines.slice(0, 3)) {
    ctx.fillText(line, 36, y);
    y += 48;
  }

  // Subtitle
  ctx.font = '400 24px "Chakra Petch", sans-serif';
  ctx.fillStyle = '#8ec5e8';
  ctx.fillText(project.subtitle, 36, y + 8);

  // Key metrics row
  const metricY = y + 66;
  const colW = 180;
  project.metrics.forEach((m, idx) => {
    const mx = 36 + idx * (colW + 14);
    ctx.fillStyle = 'rgba(0, 240, 255, 0.08)';
    ctx.fillRect(mx, metricY, colW, 82);
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(mx, metricY, colW, 82);
    ctx.font = '400 16px "Space Mono", monospace';
    ctx.fillStyle = '#7ba8c7';
    ctx.fillText(m.label.toUpperCase(), mx + 12, metricY + 14);
    ctx.font = '700 22px "Chakra Petch", sans-serif';
    ctx.fillStyle = project.accentColor;
    ctx.fillText(m.value, mx + 12, metricY + 42);
  });

  // Tags
  let tx = 36;
  let ty = metricY + 108;
  ctx.font = '600 18px "Space Mono", monospace';
  for (const tag of project.tags.slice(0, 6)) {
    const w = ctx.measureText(tag).width + 26;
    if (tx + w > 604) {
      tx = 36;
      ty += 42;
    }
    ctx.fillStyle = 'rgba(15, 36, 68, 0.9)';
    ctx.fillRect(tx, ty, w, 32);
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.4)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(tx, ty, w, 32);
    ctx.fillStyle = '#d7f3ff';
    ctx.fillText(tag, tx + 13, ty + 6);
    tx += w + 10;
  }

  // Footer CTA
  ctx.fillStyle = 'rgba(0, 240, 255, 0.16)';
  ctx.fillRect(36, 750, 568, 52);
  ctx.strokeStyle = project.accentColor;
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 750, 568, 52);
  ctx.font = '700 22px "Space Mono", monospace';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText('[ CLICK CARD TO INSPECT ARCHITECTURE ]', 320, 764);
  ctx.textAlign = 'left';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export async function buildNeuralWorld(renderer: THREE.WebGLRenderer): Promise<NeuralWorld> {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#040812');
  scene.fog = new THREE.FogExp2('#050b18', 0.022);

  const textures: THREE.Texture[] = [];
  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];

  // 1. Equirectangular dark studio reflection environment (PMREM)
  const texLoader = new THREE.TextureLoader();
  try {
    const envTex = await texLoader.loadAsync('assets/textures/neural_env.png');
    envTex.mapping = THREE.EquirectangularReflectionMapping;
    envTex.colorSpace = THREE.SRGBColorSpace;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromEquirectangular(envTex);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.65;
    pmrem.dispose();
    envTex.dispose();
  } catch {
    // Fallback gracefully if texture fails
  }

  // 2. Atmospheric Gradient Sky Dome Shader
  const skyGeo = new THREE.SphereGeometry(95, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: new THREE.Color('#060f24') },
      uHorizon: { value: new THREE.Color('#132c58') },
      uGround: { value: new THREE.Color('#040917') },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(mat3(modelMatrix) * position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      varying vec3 vWorldDir;
      void main() {
        float h = clamp(vWorldDir.y, -1.0, 1.0);
        vec3 col = h >= 0.0
          ? mix(uHorizon, uZenith, pow(max(h, 1e-4), 0.58))
          : mix(uHorizon, uGround, pow(max(-h, 1e-4), 0.45));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  scene.add(skyDome);
  disposableGeos.push(skyGeo);
  disposableMats.push(skyMat);

  // 3. Balanced High-Tech Moody Lighting (constant light count -> zero runtime recompiles)
  const hemiLight = new THREE.HemisphereLight('#70c6ff', '#0c1a36', 1.65);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight('#bfe9ff', 2.2);
  keyLight.position.set(10, 18, 12);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight('#0066ff', 1.25);
  rimLight.position.set(-14, 8, -12);
  scene.add(rimLight);

  const corePointLight = new THREE.PointLight('#00f0ff', 14, 22, 1.8);
  corePointLight.position.set(0, 2.5, 0);
  scene.add(corePointLight);

  const accentPointLight = new THREE.PointLight('#0066ff', 10, 28, 1.8);
  accentPointLight.position.set(0, 3.0, -13.5);
  scene.add(accentPointLight);

  // 4. Glowing Neural-Grid Floor Shader
  const floorGeo = new THREE.PlaneGeometry(110, 110, 1, 1);
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uCyan: { value: new THREE.Color('#00f0ff') },
      uBlue: { value: new THREE.Color('#0066ff') },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uCyan;
      uniform vec3 uBlue;
      varying vec3 vWorldPos;
      void main() {
        vec2 p = vWorldPos.xz;
        float dist = length(p);
        float fade = smoothstep(42.0, 4.0, dist);

        // Primary 1.5m grid + sub-grid
        vec2 g1 = abs(fract(p / 1.5 - 0.5) - 0.5) / fwidth(p / 1.5);
        float line1 = 1.0 - min(min(g1.x, g1.y), 1.0);

        vec2 g2 = abs(fract(p / 6.0 - 0.5) - 0.5) / fwidth(p / 6.0);
        float line2 = 1.0 - min(min(g2.x, g2.y), 1.0);

        // Radial neural pulse wave
        float wave = exp(-pow(fract(dist * 0.06 - uTime * 0.14) - 0.5, 2.0) * 90.0);
        vec3 col = mix(uBlue, uCyan, clamp(line2 + wave * 0.9, 0.0, 1.0));
        float alpha = (line1 * 0.18 + line2 * 0.34 + wave * 0.16) * fade;

        gl_FragColor = vec4(col * (0.85 + wave * 0.9), alpha);
      }
    `,
  });
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.position.y = 0.0;
  scene.add(floorMesh);
  disposableGeos.push(floorGeo);
  disposableMats.push(floorMat);

  // 5. GPU-Animated Ambient Neural Data Particles
  const particleCount = 420;
  const pPos = new Float32Array(particleCount * 3);
  const pSeed = new Float32Array(particleCount);
  for (let i = 0; i < particleCount; i++) {
    pPos[i * 3 + 0] = (Math.random() - 0.5) * 48;
    pPos[i * 3 + 1] = 0.4 + Math.random() * 9.5;
    pPos[i * 3 + 2] = (Math.random() - 0.5) * 44 - 4;
    pSeed[i] = Math.random() * 6.2831;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('aSeed', new THREE.BufferAttribute(pSeed, 1));
  const pMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
    },
    vertexShader: `
      attribute float aSeed;
      uniform float uTime;
      uniform float uPixelRatio;
      varying float vAlpha;
      void main() {
        vec3 pos = position;
        pos.y += sin(uTime * 0.65 + aSeed) * 0.35;
        pos.x += cos(uTime * 0.35 + aSeed * 1.7) * 0.22;
        vec4 mv = modelViewMatrix * vec4(pos, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp((18.0 * uPixelRatio) / max(-mv.z, 1.0), 2.0, 9.0);
        vAlpha = 0.35 + 0.55 * (0.5 + 0.5 * sin(uTime * 1.4 + aSeed * 3.0));
      }
    `,
    fragmentShader: `
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        float glow = smoothstep(0.5, 0.05, d);
        vec3 col = mix(vec3(0.0, 0.4, 1.0), vec3(0.0, 0.94, 1.0), glow);
        gl_FragColor = vec4(col, glow * vAlpha * 0.75);
      }
    `,
  });
  const particles = new THREE.Points(pGeo, pMat);
  scene.add(particles);
  disposableGeos.push(pGeo);
  disposableMats.push(pMat);

  // 6. Central 3D Neural Core (Blender GLB + Synaptic Web)
  const corePivot = new THREE.Group();
  corePivot.position.set(1.15, 0.0, 0.0);
  scene.add(corePivot);

  let gyroOuter: THREE.Object3D | null = null;
  let gyroMid: THREE.Object3D | null = null;
  let gyroInner: THREE.Object3D | null = null;
  let coreShell: THREE.Object3D | null = null;

  const gltfLoader = new GLTFLoader();
  try {
    const gltf = await gltfLoader.loadAsync('assets/models/neural_core.glb');
    const model = gltf.scene;
    model.scale.setScalar(1.08);
    corePivot.add(model);
    gyroOuter = model.getObjectByName('GyroRingOuter') ?? null;
    gyroMid = model.getObjectByName('GyroRingMid') ?? null;
    gyroInner = model.getObjectByName('GyroRingInner') ?? null;
    coreShell = model.getObjectByName('CoreShell') ?? null;
  } catch (err) {
    console.warn('Could not load neural_core.glb, creating fallback core:', err);
    const fbGeo = new THREE.IcosahedronGeometry(1.1, 1);
    const fbMat = new THREE.MeshStandardMaterial({
      color: '#091529',
      emissive: '#00f0ff',
      emissiveIntensity: 0.7,
      wireframe: true,
    });
    const fb = new THREE.Mesh(fbGeo, fbMat);
    fb.position.y = 2.0;
    corePivot.add(fb);
    coreShell = fb;
    disposableGeos.push(fbGeo);
    disposableMats.push(fbMat);
  }

  // Synaptic Neural Network Halo around the Core
  const synapseGroup = new THREE.Group();
  synapseGroup.position.set(0, 2.15, 0);
  corePivot.add(synapseGroup);

  const synPoints: THREE.Vector3[] = [];
  const synNodeCount = 26;
  for (let i = 0; i < synNodeCount; i++) {
    const phi = Math.acos(1 - (2 * (i + 0.5)) / synNodeCount);
    const theta = Math.PI * (1 + Math.sqrt(5)) * i;
    const r = 2.25 + (i % 3) * 0.32;
    synPoints.push(
      new THREE.Vector3(
        r * Math.sin(phi) * Math.cos(theta),
        r * Math.cos(phi) * 0.82,
        r * Math.sin(phi) * Math.sin(theta)
      )
    );
  }

  const synSphereGeo = new THREE.SphereGeometry(0.055, 10, 10);
  const synSphereMat = new THREE.MeshBasicMaterial({ color: '#00f0ff' });
  const synInst = new THREE.InstancedMesh(synSphereGeo, synSphereMat, synNodeCount);
  const dummy = new THREE.Object3D();
  synPoints.forEach((pt, idx) => {
    dummy.position.copy(pt);
    dummy.updateMatrix();
    synInst.setMatrixAt(idx, dummy.matrix);
  });
  synInst.instanceMatrix.needsUpdate = true;
  synapseGroup.add(synInst);
  disposableGeos.push(synSphereGeo);
  disposableMats.push(synSphereMat);

  const edgeVerts: number[] = [];
  for (let i = 0; i < synPoints.length; i++) {
    for (let j = i + 1; j < synPoints.length; j++) {
      if (synPoints[i].distanceTo(synPoints[j]) < 2.05) {
        edgeVerts.push(
          synPoints[i].x,
          synPoints[i].y,
          synPoints[i].z,
          synPoints[j].x,
          synPoints[j].y,
          synPoints[j].z
        );
      }
    }
  }
  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
  const edgeMat = new THREE.LineBasicMaterial({
    color: '#00b7ff',
    transparent: true,
    opacity: 0.34,
  });
  synapseGroup.add(new THREE.LineSegments(edgeGeo, edgeMat));
  disposableGeos.push(edgeGeo);
  disposableMats.push(edgeMat);

  // Connecting Data Pathways on the Floor from Central Core to each Zone
  const conduitTargets = [
    new THREE.Vector3(12.0, 0.04, -2.5),
    new THREE.Vector3(-12.0, 0.04, -2.6),
    new THREE.Vector3(0.0, 0.04, -13.5),
  ];
  const conduitMat = new THREE.LineBasicMaterial({
    color: '#00f0ff',
    transparent: true,
    opacity: 0.38,
  });
  disposableMats.push(conduitMat);
  for (const dest of conduitTargets) {
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(1.15, 0.04, 0.0),
      new THREE.Vector3((1.15 + dest.x) * 0.5, 0.04, dest.z * 0.25),
      dest
    );
    const pts = curve.getPoints(28);
    const cGeo = new THREE.BufferGeometry().setFromPoints(pts);
    scene.add(new THREE.Line(cGeo, conduitMat));
    disposableGeos.push(cGeo);
  }

  // 7. TECH STACK 3D ZONE (Orbiting 3-Category Constellation at [12, 2.25, -2.5])
  const techZoneGroup = new THREE.Group();
  techZoneGroup.position.set(12.0, 2.25, -2.5);
  scene.add(techZoneGroup);

  // Glowing pedestal rings for Tech Stack zone
  const ringConfigs = [
    { radius: 4.15, y: 1.35, color: '#00f0ff' },
    { radius: 3.45, y: 0.0, color: '#2b8cff' },
    { radius: 3.85, y: -1.35, color: '#00e5a0' },
  ];
  for (const rc of ringConfigs) {
    const rGeo = new THREE.TorusGeometry(rc.radius, 0.02, 10, 80);
    rGeo.rotateX(Math.PI / 2);
    const rMat = new THREE.MeshBasicMaterial({
      color: rc.color,
      transparent: true,
      opacity: 0.32,
    });
    const rMesh = new THREE.Mesh(rGeo, rMat);
    rMesh.position.y = rc.y - 0.42;
    techZoneGroup.add(rMesh);
    disposableGeos.push(rGeo);
    disposableMats.push(rMat);
  }

  // Central mini beacon inside Tech Stack cluster
  const techCoreGeo = new THREE.OctahedronGeometry(0.65, 0);
  const techCoreMat = new THREE.MeshStandardMaterial({
    color: '#07142b',
    emissive: '#0066ff',
    emissiveIntensity: 1.1,
    metalness: 0.85,
    roughness: 0.2,
  });
  const techCoreMesh = new THREE.Mesh(techCoreGeo, techCoreMat);
  techZoneGroup.add(techCoreMesh);
  disposableGeos.push(techCoreGeo);
  disposableMats.push(techCoreMat);

  const techNodes: InteractiveTechNode[] = [];
  const interactiveMeshes: THREE.Object3D[] = [];

  const badgeGeo = new THREE.PlaneGeometry(1.78, 0.62);
  const frameGeo = new THREE.BoxGeometry(1.86, 0.70, 0.08);
  disposableGeos.push(badgeGeo, frameGeo);

  const nodesByRing: TechNodeData[][] = [[], [], []];
  for (const n of TECH_NODES) nodesByRing[n.ringIndex].push(n);

  nodesByRing.forEach((ringNodes, rIdx) => {
    const rc = ringConfigs[rIdx];
    const count = ringNodes.length;
    const speed = rIdx === 0 ? 0.12 : rIdx === 1 ? -0.15 : 0.11;

    ringNodes.forEach((nodeData, idx) => {
      // Spread nicely across the front/sides so all nodes are visible & orbiting
      const angle = (idx / count) * Math.PI * 2 + rIdx * 0.45;
      const g = new THREE.Group();

      const tex = createTechBadgeTexture(nodeData);
      textures.push(tex);

      const frameMat = new THREE.MeshStandardMaterial({
        color: '#061224',
        emissive: new THREE.Color(nodeData.color),
        emissiveIntensity: 0.45,
        metalness: 0.8,
        roughness: 0.25,
        transparent: true,
        opacity: 0.96,
      });
      const faceMat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.98,
      });
      disposableMats.push(frameMat, faceMat);

      const frameMesh = new THREE.Mesh(frameGeo, frameMat);
      frameMesh.userData = { kind: 'tech', id: nodeData.id };
      g.add(frameMesh);

      const frontFace = new THREE.Mesh(badgeGeo, faceMat);
      frontFace.position.z = 0.044;
      frontFace.userData = { kind: 'tech', id: nodeData.id };
      g.add(frontFace);

      const backFace = new THREE.Mesh(badgeGeo, faceMat);
      backFace.position.z = -0.044;
      backFace.rotation.y = Math.PI;
      backFace.userData = { kind: 'tech', id: nodeData.id };
      g.add(backFace);

      const lx = Math.sin(angle) * rc.radius;
      const lz = Math.cos(angle) * rc.radius * 0.55;
      g.position.set(lx, rc.y, lz);
      techZoneGroup.add(g);

      interactiveMeshes.push(frameMesh, frontFace);
      techNodes.push({
        data: nodeData,
        group: g,
        hitMesh: frameMesh,
        frameMat,
        faceMat,
        baseLocalPos: new THREE.Vector3(lx, rc.y, lz),
        orbitAngle: angle,
        orbitRadius: rc.radius,
        orbitHeight: rc.y,
        orbitSpeed: speed,
        hoverAmount: 0,
      });
    });
  });

  // 8. PROJECTS 3D ZONE (Holographic Trading Cards at [-12, 2.2, -2.6])
  const projectsZoneGroup = new THREE.Group();
  projectsZoneGroup.position.set(-12.0, 2.2, -2.6);
  scene.add(projectsZoneGroup);

  const projectCards: InteractiveProjectCard[] = [];
  const cardFaceGeo = new THREE.PlaneGeometry(2.45, 3.22);
  const cardFrameGeo = new THREE.BoxGeometry(2.58, 3.35, 0.1);
  disposableGeos.push(cardFaceGeo, cardFrameGeo);

  PROJECTS.forEach((proj, idx) => {
    const offset = idx - 1; // -1, 0, +1
    const basePos = new THREE.Vector3(offset * 3.1, 0.0, Math.abs(offset) * 0.45);
    const baseRotY = -offset * 0.22;

    const g = new THREE.Group();
    g.position.copy(basePos);
    g.rotation.y = baseRotY;

    const tex = createProjectCardTexture(proj);
    textures.push(tex);

    const frameMat = new THREE.MeshStandardMaterial({
      color: '#061224',
      emissive: new THREE.Color(proj.accentColor),
      emissiveIntensity: 0.55,
      metalness: 0.85,
      roughness: 0.2,
    });
    const faceMat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: 0.98,
    });
    disposableMats.push(frameMat, faceMat);

    const frameMesh = new THREE.Mesh(cardFrameGeo, frameMat);
    frameMesh.userData = { kind: 'project', id: proj.id };
    g.add(frameMesh);

    const frontFace = new THREE.Mesh(cardFaceGeo, faceMat);
    frontFace.position.z = 0.055;
    frontFace.userData = { kind: 'project', id: proj.id };
    g.add(frontFace);

    projectsZoneGroup.add(g);
    interactiveMeshes.push(frameMesh, frontFace);

    projectCards.push({
      data: proj,
      group: g,
      hitMesh: frameMesh,
      frameMat,
      basePos,
      baseRotY,
      hoverAmount: 0,
    });
  });

  // Subtle holographic platform ring under Projects
  const projBaseGeo = new THREE.RingGeometry(4.2, 4.45, 48);
  projBaseGeo.rotateX(-Math.PI / 2);
  const projBaseMat = new THREE.MeshBasicMaterial({
    color: '#00f0ff',
    transparent: true,
    opacity: 0.28,
    side: THREE.DoubleSide,
  });
  const projBase = new THREE.Mesh(projBaseGeo, projBaseMat);
  projBase.position.set(0, -2.15, 0.2);
  projectsZoneGroup.add(projBase);
  disposableGeos.push(projBaseGeo);
  disposableMats.push(projBaseMat);

  // 9. CONTACT 3D ZONE (Holographic Terminal Portal Arch at [0, 2.1, -13.5])
  const contactZoneGroup = new THREE.Group();
  contactZoneGroup.position.set(0.0, 2.1, -13.5);
  scene.add(contactZoneGroup);

  const portalOuterGeo = new THREE.TorusGeometry(3.4, 0.06, 12, 72);
  const portalOuterMat = new THREE.MeshStandardMaterial({
    color: '#071428',
    emissive: '#00f0ff',
    emissiveIntensity: 1.25,
    metalness: 0.9,
    roughness: 0.2,
  });
  const portalOuter = new THREE.Mesh(portalOuterGeo, portalOuterMat);
  contactZoneGroup.add(portalOuter);

  const portalInnerGeo = new THREE.TorusGeometry(2.85, 0.035, 10, 64);
  const portalInnerMat = new THREE.MeshStandardMaterial({
    color: '#071428',
    emissive: '#0066ff',
    emissiveIntensity: 1.4,
    metalness: 0.9,
    roughness: 0.2,
  });
  const portalInner = new THREE.Mesh(portalInnerGeo, portalInnerMat);
  portalInner.position.z = -0.35;
  contactZoneGroup.add(portalInner);

  const portalPulseGeo = new THREE.TorusGeometry(2.35, 0.025, 10, 48);
  const portalPulseMat = new THREE.MeshStandardMaterial({
    color: '#00ff9d',
    emissive: '#00ff9d',
    emissiveIntensity: 0.9,
    transparent: true,
    opacity: 0.75,
  });
  const portalPulse = new THREE.Mesh(portalPulseGeo, portalPulseMat);
  portalPulse.position.z = -0.65;
  contactZoneGroup.add(portalPulse);

  disposableGeos.push(portalOuterGeo, portalInnerGeo, portalPulseGeo);
  disposableMats.push(portalOuterMat, portalInnerMat, portalPulseMat);

  let contactPulseBoost = 0;

  return {
    scene,
    techNodes,
    projectCards,
    interactiveMeshes,
    textures,
    setContactPulseBoost(boost: number) {
      contactPulseBoost = boost;
    },
    update(dt, elapsed, pointerNdc, activeCategory, hoveredId) {
      floorMat.uniforms.uTime.value = elapsed;
      pMat.uniforms.uTime.value = elapsed;

      // Central Neural Core gentle rotation + mouse parallax response
      corePivot.rotation.y += dt * 0.16;
      const targetTiltX = pointerNdc.y * 0.16;
      const targetTiltZ = -pointerNdc.x * 0.16;
      corePivot.rotation.x += (targetTiltX - corePivot.rotation.x) * Math.min(1, dt * 4.5);
      corePivot.rotation.z += (targetTiltZ - corePivot.rotation.z) * Math.min(1, dt * 4.5);

      if (gyroOuter) {
        gyroOuter.rotation.z += dt * 0.34;
        gyroOuter.rotation.x += dt * 0.18;
      }
      if (gyroMid) {
        gyroMid.rotation.y -= dt * 0.48;
        gyroMid.rotation.z += dt * 0.14;
      }
      if (gyroInner) {
        gyroInner.rotation.x += dt * 0.65;
        gyroInner.rotation.y += dt * 0.32;
      }
      if (coreShell) {
        coreShell.rotation.y -= dt * 0.25;
      }
      synapseGroup.rotation.y -= dt * 0.11;
      synapseGroup.rotation.x = Math.sin(elapsed * 0.4) * 0.12;

      // Tech Stack orbiting nodes + hover highlight / float-forward
      techCoreMesh.rotation.y += dt * 0.6;
      techCoreMesh.rotation.x += dt * 0.35;

      for (const node of techNodes) {
        const isHovered = hoveredId === `tech:${node.data.id}`;
        const matchesCat = activeCategory === 'all' || node.data.category === activeCategory;

        // Pause this node's orbit slightly when hovered so it is easy to read
        if (!isHovered) {
          node.orbitAngle += dt * node.orbitSpeed * (matchesCat ? 1.0 : 0.45);
        }

        const targetHover = isHovered ? 1 : 0;
        node.hoverAmount += (targetHover - node.hoverAmount) * Math.min(1, dt * 10);

        const lx = Math.sin(node.orbitAngle) * node.orbitRadius;
        const lz = Math.cos(node.orbitAngle) * node.orbitRadius * 0.56;
        const bob = Math.sin(elapsed * 1.4 + node.orbitAngle * 2.0) * 0.08;

        // Float forward (+Z toward Tech Stack camera) & scale up on hover
        node.group.position.set(
          lx,
          node.orbitHeight + bob + node.hoverAmount * 0.12,
          lz + node.hoverAmount * 0.85
        );
        const s = (matchesCat ? 1.0 : 0.86) + node.hoverAmount * 0.18;
        node.group.scale.setScalar(s);

        // Gently face the viewer
        node.group.rotation.y = Math.sin(node.orbitAngle) * 0.25 * (1 - node.hoverAmount);

        const baseEmissive = matchesCat ? 0.48 : 0.14;
        node.frameMat.emissiveIntensity = baseEmissive + node.hoverAmount * 1.35;
        node.faceMat.opacity = matchesCat ? 0.98 : 0.34;
        node.frameMat.opacity = matchesCat ? 0.96 : 0.32;
      }

      // Projects holographic cards gentle float + trading-card hover pull
      for (let i = 0; i < projectCards.length; i++) {
        const card = projectCards[i];
        const isHovered = hoveredId === `project:${card.data.id}`;
        const targetHover = isHovered ? 1 : 0;
        card.hoverAmount += (targetHover - card.hoverAmount) * Math.min(1, dt * 9);

        const bob = Math.sin(elapsed * 1.35 + i * 1.6) * 0.09;
        card.group.position.set(
          card.basePos.x,
          card.basePos.y + bob + card.hoverAmount * 0.18,
          card.basePos.z + card.hoverAmount * 0.72
        );
        card.group.rotation.y =
          card.baseRotY * (1 - card.hoverAmount * 0.65) + pointerNdc.x * 0.1 * card.hoverAmount;
        card.group.rotation.x = -pointerNdc.y * 0.08 * card.hoverAmount;
        card.group.scale.setScalar(1 + card.hoverAmount * 0.07);
        card.frameMat.emissiveIntensity = 0.55 + card.hoverAmount * 1.15;
      }

      // Contact portal rings rotation & success pulse
      contactPulseBoost = Math.max(0, contactPulseBoost - dt * 0.85);
      portalOuter.rotation.z += dt * (0.22 + contactPulseBoost * 1.2);
      portalInner.rotation.z -= dt * (0.35 + contactPulseBoost * 1.6);
      portalPulse.rotation.z += dt * (0.55 + contactPulseBoost * 2.0);
      portalPulseMat.emissiveIntensity = 0.95 + Math.sin(elapsed * 2.5) * 0.35 + contactPulseBoost * 1.8;
    },
    dispose() {
      for (const t of textures) t.dispose();
      for (const g of disposableGeos) g.dispose();
      for (const m of disposableMats) m.dispose();
    },
  };
}
