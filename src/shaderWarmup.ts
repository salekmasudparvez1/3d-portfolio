import * as THREE from 'three';
import type { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';

export interface WarmupOptions {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
  composer?: EffectComposer;
  textures?: THREE.Texture[];
}

export async function warmupShaders({
  renderer,
  scene,
  camera,
  composer,
  textures = [],
}: WarmupOptions): Promise<void> {
  const savedState: Array<{
    obj: THREE.Object3D;
    visible: boolean;
    frustumCulled: boolean;
  }> = [];

  const liveVisibleLights = new Set<THREE.Light>();
  scene.traverseVisible((obj) => {
    if (obj instanceof THREE.Light) liveVisibleLights.add(obj);
  });

  const prevTarget = renderer.getRenderTarget();
  const usesOffscreenPass =
    composer !== undefined &&
    composer.passes.filter((pass) => pass.enabled).length > 1;

  try {
    scene.traverse((obj) => {
      if (obj instanceof THREE.Light) {
        if (obj.visible && !liveVisibleLights.has(obj)) {
          savedState.push({
            obj,
            visible: obj.visible,
            frustumCulled: obj.frustumCulled,
          });
          obj.visible = false;
        }
        return;
      }
      if (obj instanceof THREE.Camera) return;
      if (!obj.visible || obj.frustumCulled) {
        savedState.push({
          obj,
          visible: obj.visible,
          frustumCulled: obj.frustumCulled,
        });
        obj.visible = true;
        obj.frustumCulled = false;
      }
    });

    for (const tex of textures) renderer.initTexture(tex);

    if (usesOffscreenPass && composer) {
      renderer.setRenderTarget(composer.readBuffer);
    }
    await renderer.compileAsync(scene, camera);
    if (usesOffscreenPass) renderer.setRenderTarget(prevTarget);

    if (composer) composer.render();
    else renderer.render(scene, camera);

    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  } finally {
    if (usesOffscreenPass) renderer.setRenderTarget(prevTarget);
    for (const entry of savedState) {
      entry.obj.visible = entry.visible;
      entry.obj.frustumCulled = entry.frustumCulled;
    }
  }
}
