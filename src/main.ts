import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createAudio } from '@pillowfort/web-kit/audio';
import { PROJECTS, SECTION_ORDER, TECH_NODES, ZONE_CAMERAS } from './data';
import { buildNeuralWorld } from './scene/neuralWorld';
import { warmupShaders } from './shaderWarmup';
import { createOverlay } from './ui/overlay';
import type { PortfolioState, SectionId, TechCategory } from './types';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement;

  // Wait for bundled offline fonts so canvas textures render with Chakra Petch & Space Mono
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }

  // Renderer setup (DPR capped at 1.5 for smooth 60fps with bloom on desktop & Android mobile)
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const camera = new THREE.PerspectiveCamera(48, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 180);

  // Audio system (unlocks cleanly on first pointer/key gesture)
  const audio = createAudio({
    bgmVolume: 0.24,
    sfxVolume: 0.45,
    muteStorageKey: 'parvez_neural_muted',
    defaultSfxMinGapMs: 55,
  });
  let audioStarted = false;
  audio
    .load({
      bgm: 'assets/audio/ambient_neural.mp3',
      hover: 'assets/audio/sfx_hover.wav',
      click: 'assets/audio/sfx_click.wav',
      whoosh: 'assets/audio/sfx_whoosh.wav',
      open: 'assets/audio/sfx_open.wav',
      success: 'assets/audio/sfx_success.wav',
    })
    .catch(() => {});

  function ensureAudioUnlocked(): void {
    audio.unlock();
    if (!audioStarted) {
      audioStarted = true;
      audio.playBgm('bgm', { loop: true, volume: 0.24, fadeMs: 900 });
    }
  }

  // Portfolio state exposed on window.game
  const state: PortfolioState = {
    screen: 'playing',
    section: 'about',
    score: 0,
    lives: 1,
    player: { x: 0, y: 2.5, z: 8.6 },
    activeProject: null,
    resumeOpen: false,
    hoveredNode: null,
    activeCategory: 'all',
    formSubmitted: false,
    muted: audio.isMuted(),
    ready: false,
    visitedSections: ['about'],
  };

  // Build 3D Neural World
  const world = await buildNeuralWorld(renderer);

  // EffectComposer with disciplined half-res selective bloom
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(world.scene, camera));
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(1, Math.floor(window.innerWidth / 2)), Math.max(1, Math.floor(window.innerHeight / 2))),
    0.34,
    0.45,
    0.88
  );
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  // Camera state & smooth interpolation vectors
  const currentCamPos = new THREE.Vector3();
  const desiredCamPos = new THREE.Vector3();
  const currentLookAt = new THREE.Vector3();
  const desiredLookAt = new THREE.Vector3();
  const pointerNdc = new THREE.Vector2(0, 0);
  const smoothPointer = new THREE.Vector2(0, 0);
  const orbitOffset = new THREE.Vector2(0, 0);
  const targetOrbitOffset = new THREE.Vector2(0, 0);

  function getViewportMetrics(): { aspect: number; isPortrait: boolean; isCompactLandscape: boolean; narrowT: number } {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    const aspect = w / h;
    const isPortrait = aspect < 0.92;
    const isCompactLandscape = h < 500 && aspect >= 1.2;
    // 0 on desktop/landscape (>= 1.1), smoothly ramps to 1.0 on narrow Android portrait (~0.45)
    const narrowT = THREE.MathUtils.clamp((1.1 - aspect) / 0.65, 0, 1);
    return { aspect, isPortrait, isCompactLandscape, narrowT };
  }

  function applyZoneTarget(sec: SectionId, snap = false): void {
    const cfg = ZONE_CAMERAS[sec];
    const { isPortrait, isCompactLandscape, narrowT } = getViewportMetrics();

    // Adapt vertical FOV for narrow portrait phones so 3D landmarks stay cleanly framed
    const targetFov = THREE.MathUtils.lerp(48, 62, narrowT);
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov = targetFov;
      camera.updateProjectionMatrix();
    }

    // Use mobile framing on portrait phones; on compact landscape phones keep left-side Hero framing
    const usePortraitFraming = isPortrait || (window.innerWidth < 820 && !isCompactLandscape);
    const pos = usePortraitFraming ? cfg.mobilePosition : cfg.position;
    const tgt = usePortraitFraming ? cfg.mobileTarget : cfg.target;

    // Pull camera back proportionally on narrow aspect ratios so Tech cluster & Project cards fit cleanly
    let zPullback = 0;
    if (narrowT > 0.01) {
      if (sec === 'about') zPullback = narrowT * 1.4;
      else if (sec === 'tech') zPullback = narrowT * 3.8;
      else if (sec === 'projects') zPullback = narrowT * 5.2;
      else if (sec === 'contact') zPullback = narrowT * 1.1;
    }

    desiredCamPos.set(pos[0], pos[1], pos[2] + zPullback);
    desiredLookAt.set(tgt[0], tgt[1], tgt[2]);
    targetOrbitOffset.set(0, 0);

    if (snap) {
      currentCamPos.copy(desiredCamPos);
      currentLookAt.copy(desiredLookAt);
      camera.position.copy(currentCamPos);
      camera.lookAt(currentLookAt);
    }
  }

  applyZoneTarget('about', true);

  // Overlay UI
  const overlay = createOverlay({
    onSelectSection(sec) {
      ensureAudioUnlocked();
      goToSection(sec);
    },
    onSelectCategory(cat) {
      ensureAudioUnlocked();
      audio.playSfx('click', { volume: 0.4 });
      setCategoryFilter(cat);
    },
    onSelectProject(projectId) {
      ensureAudioUnlocked();
      openProject(projectId);
    },
    onCloseProject() {
      audio.playSfx('click', { volume: 0.35 });
      closeProject();
    },
    onOpenResume() {
      ensureAudioUnlocked();
      openResume();
    },
    onCloseResume() {
      audio.playSfx('click', { volume: 0.35 });
      closeResume();
    },
    onToggleMute() {
      ensureAudioUnlocked();
      audio.toggleMute();
      state.muted = audio.isMuted();
      overlay.setMuted(state.muted);
    },
    onFormSubmit(_name, _email, _message) {
      ensureAudioUnlocked();
      audio.playSfx('success', { volume: 0.55 });
      state.formSubmitted = true;
      state.score += 50;
      world.setContactPulseBoost(1.6);
    },
    onHoverUi() {
      if (audioStarted) audio.playSfx('hover', { volume: 0.22, jitter: 0.06 });
    },
    onClickUi() {
      ensureAudioUnlocked();
      audio.playSfx('click', { volume: 0.38 });
    },
  });

  overlay.setMuted(state.muted);
  overlay.setSection('about');

  function goToSection(sec: SectionId): void {
    if (state.section !== sec) {
      audio.playSfx('whoosh', { volume: 0.42 });
    } else {
      audio.playSfx('click', { volume: 0.3 });
    }
    state.section = sec;
    if (!state.visitedSections.includes(sec)) {
      state.visitedSections.push(sec);
      state.score += 25;
    }
    applyZoneTarget(sec, false);
    overlay.setSection(sec);
    if (state.activeProject) closeProject();
    if (state.resumeOpen) closeResume();
  }

  function setCategoryFilter(cat: TechCategory | 'all'): void {
    state.activeCategory = cat;
    overlay.setCategory(cat);
  }

  function openProject(projectId: string): void {
    const proj = PROJECTS.find((p) => p.id === projectId);
    if (!proj) return;
    if (state.resumeOpen) closeResume();
    state.activeProject = proj.id;
    state.score += 15;
    audio.playSfx('open', { volume: 0.48 });
    overlay.openProjectModal(proj);
  }

  function closeProject(): void {
    state.activeProject = null;
    overlay.closeProjectModal();
  }

  function openResume(): void {
    if (state.activeProject) closeProject();
    state.resumeOpen = true;
    audio.playSfx('open', { volume: 0.42 });
    overlay.openResumeModal();
  }

  function closeResume(): void {
    state.resumeOpen = false;
    overlay.closeResumeModal();
  }

  // Warm up WebGL2 shaders behind the subtle loading screen
  await warmupShaders({
    renderer,
    scene: world.scene,
    camera,
    composer,
    textures: world.textures,
  });

  state.ready = true;
  overlay.setReady();

  // Raycasting & Clean Pointer / Android Touch Handling
  const raycaster = new THREE.Raycaster();
  let lastHoveredKey: string | null = null;
  let lastPointerClient = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5 };
  let activePointerId: number | null = null;
  let isDragging = false;
  let dragOrigin = { x: 0, y: 0 };
  let dragLast = { x: 0, y: 0 };
  let dragMoved = false;

  function isModalOpen(): boolean {
    return state.activeProject !== null || state.resumeOpen;
  }

  function updatePointerCoords(clientX: number, clientY: number): void {
    const rect = canvas.getBoundingClientRect();
    pointerNdc.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    lastPointerClient = { x: clientX, y: clientY };
  }

  function performRaycast(): { kind: 'tech' | 'project'; id: string } | null {
    if (isModalOpen()) return null;
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(world.interactiveMeshes, false);
    if (hits.length === 0) return null;
    const ud = hits[0].object.userData as { kind?: 'tech' | 'project'; id?: string };
    if (ud.kind && ud.id) return { kind: ud.kind, id: ud.id };
    return null;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (isModalOpen()) return;
    if (activePointerId !== null) return; // Ignore secondary fingers on multi-touch
    ensureAudioUnlocked();
    activePointerId = e.pointerId;
    updatePointerCoords(e.clientX, e.clientY);
    isDragging = true;
    dragMoved = false;
    dragOrigin = { x: e.clientX, y: e.clientY };
    dragLast = { x: e.clientX, y: e.clientY };
    canvas.style.cursor = 'grabbing';
  });

  canvas.addEventListener('pointermove', (e) => {
    if (isModalOpen()) return;

    if (isDragging) {
      if (e.pointerId !== activePointerId) return;
      updatePointerCoords(e.clientX, e.clientY);
      const totalDist = Math.hypot(e.clientX - dragOrigin.x, e.clientY - dragOrigin.y);
      const threshold = e.pointerType === 'touch' ? 12 : 6;
      if (totalDist > threshold) dragMoved = true;

      const dx = e.clientX - dragLast.x;
      const dy = e.clientY - dragLast.y;
      const sensX = e.pointerType === 'touch' ? 0.0095 : 0.008;
      const sensY = e.pointerType === 'touch' ? 0.007 : 0.006;
      targetOrbitOffset.x = THREE.MathUtils.clamp(targetOrbitOffset.x - dx * sensX, -2.4, 2.4);
      targetOrbitOffset.y = THREE.MathUtils.clamp(targetOrbitOffset.y + dy * sensY, -1.2, 1.5);
      dragLast = { x: e.clientX, y: e.clientY };
      return;
    }

    // Hover raycast for mouse/pen only (touch uses explicit tap on pointerup)
    if (e.pointerType === 'touch') return;
    updatePointerCoords(e.clientX, e.clientY);

    const hit = performRaycast();
    const key = hit ? `${hit.kind}:${hit.id}` : null;
    if (key !== lastHoveredKey) {
      lastHoveredKey = key;
      state.hoveredNode = key;
      if (key && audioStarted) {
        audio.playSfx('hover', { volume: 0.28, jitter: 0.05 });
      }
    }

    canvas.style.cursor = hit ? 'pointer' : 'grab';

    if (hit && hit.kind === 'tech') {
      const node = TECH_NODES.find((n) => n.id === hit.id) ?? null;
      overlay.showTooltip(node, lastPointerClient.x, lastPointerClient.y);
    } else {
      overlay.showTooltip(null, 0, 0);
    }
  });

  function finishPointerGesture(e: PointerEvent, cancelled: boolean): void {
    if (!isDragging || e.pointerId !== activePointerId) return;
    isDragging = false;
    activePointerId = null;
    canvas.style.cursor = lastHoveredKey ? 'pointer' : 'grab';

    if (cancelled || dragMoved || isModalOpen()) return;

    updatePointerCoords(e.clientX, e.clientY);
    const hit = performRaycast();
    if (hit) {
      if (hit.kind === 'project') {
        if (e.pointerType === 'touch') navigator.vibrate?.(12);
        openProject(hit.id);
      } else if (hit.kind === 'tech') {
        const node = TECH_NODES.find((n) => n.id === hit.id) ?? null;
        if (node) {
          lastHoveredKey = `tech:${node.id}`;
          state.hoveredNode = lastHoveredKey;
          audio.playSfx('click', { volume: 0.35 });
          if (e.pointerType === 'touch') navigator.vibrate?.(10);
          overlay.showTooltip(node, lastPointerClient.x, lastPointerClient.y);
        }
      }
    } else if (e.pointerType === 'touch' || lastHoveredKey?.startsWith('tech:')) {
      // Tapping empty space dismisses any pinned tech node tooltip
      lastHoveredKey = null;
      state.hoveredNode = null;
      overlay.showTooltip(null, 0, 0);
    }
  }

  window.addEventListener('pointerup', (e) => finishPointerGesture(e, false));
  window.addEventListener('pointercancel', (e) => finishPointerGesture(e, true));

  // Scroll Wheel Section Navigation (debounced so one scroll smoothly transitions to next/prev zone)
  let lastWheelTime = 0;
  window.addEventListener(
    'wheel',
    (e) => {
      if (isModalOpen()) return;
      // Allow scrolling inside contact form or scrollable panels without hijacking
      const target = e.target as HTMLElement | null;
      if (target && target.closest('.scrollable-panel')) return;

      const now = performance.now();
      if (now - lastWheelTime < 550) return;
      if (Math.abs(e.deltaY) < 18) return;

      ensureAudioUnlocked();
      lastWheelTime = now;
      const idx = SECTION_ORDER.indexOf(state.section);
      const nextIdx = e.deltaY > 0
        ? Math.min(SECTION_ORDER.length - 1, idx + 1)
        : Math.max(0, idx - 1);
      if (nextIdx !== idx) {
        goToSection(SECTION_ORDER[nextIdx]);
      }
    },
    { passive: true }
  );

  // Keyboard Navigation (Escape closes modal, Left/Right or 1-4 switch sections)
  window.addEventListener('keydown', (e) => {
    const activeTag = (document.activeElement?.tagName ?? '').toLowerCase();
    const typing = activeTag === 'input' || activeTag === 'textarea';
    if (e.key === 'Escape') {
      if (state.activeProject) {
        closeProject();
        return;
      }
      if (state.resumeOpen) {
        closeResume();
        return;
      }
    }
    if (typing || isModalOpen()) return;

    if (e.key === '1') goToSection('about');
    else if (e.key === '2') goToSection('tech');
    else if (e.key === '3') goToSection('projects');
    else if (e.key === '4') goToSection('contact');
    else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      const idx = SECTION_ORDER.indexOf(state.section);
      if (idx < SECTION_ORDER.length - 1) goToSection(SECTION_ORDER[idx + 1]);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      const idx = SECTION_ORDER.indexOf(state.section);
      if (idx > 0) goToSection(SECTION_ORDER[idx - 1]);
    }
  });

  // Responsive Resize Handler (handles Android Chrome address bar resize & orientation flips)
  function handleResize(): void {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    camera.aspect = w / h;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    bloomPass.resolution.set(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
    applyZoneTarget(state.section, false);
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', () => {
    window.setTimeout(handleResize, 120);
  });

  // WebGL Context Lost Safeguard
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
  });

  // Pause rendering when tab is hidden
  let paused = false;
  document.addEventListener('visibilitychange', () => {
    paused = document.hidden;
  });

  // Deterministic Simulation Step
  let elapsed = 0;
  function step(dt: number): void {
    elapsed += dt;

    smoothPointer.lerp(pointerNdc, Math.min(1, dt * 6));
    orbitOffset.lerp(targetOrbitOffset, Math.min(1, dt * 5));

    const lerpFactor = 1 - Math.exp(-4.2 * dt);
    currentCamPos.lerp(desiredCamPos, lerpFactor);
    currentLookAt.lerp(desiredLookAt, lerpFactor);

    // Apply subtle mouse parallax + touch-drag orbit offset
    const parallaxX = smoothPointer.x * 0.45 + orbitOffset.x;
    const parallaxY = smoothPointer.y * 0.26 + orbitOffset.y;

    camera.position.set(
      currentCamPos.x + parallaxX,
      Math.max(0.85, currentCamPos.y + parallaxY),
      currentCamPos.z
    );
    camera.lookAt(currentLookAt);

    state.player.x = Number(camera.position.x.toFixed(2));
    state.player.y = Number(camera.position.y.toFixed(2));
    state.player.z = Number(camera.position.z.toFixed(2));

    world.update(dt, elapsed, smoothPointer, state.activeCategory, lastHoveredKey);
  }

  // Expose window.game debug & playtest API
  window.game = {
    state,
    sim(seconds: number) {
      const steps = Math.max(1, Math.round(seconds * 60));
      const dt = seconds / steps;
      for (let i = 0; i < steps; i++) step(dt);
    },
    goToSection,
    openProject,
    closeProject,
    openResume,
    closeResume,
    setCategoryFilter,
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    },
  };

  // Main Animation Loop using THREE.Timer
  const timer = new THREE.Timer();
  function animate(time: number): void {
    requestAnimationFrame(animate);
    timer.update(time);
    if (paused) return;
    const dt = Math.min(timer.getDelta(), 0.05);
    step(dt);
    composer.render();
  }
  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error('Failed to bootstrap Parvez Neural Workspace:', err);
});
