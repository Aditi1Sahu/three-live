/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as THREE from 'three';
import {
  collectFramingCorners,
  FramingController,
  framingPlugin,
  parseCameraFraming,
  solveOpticalTargetY,
} from '../src/plugins/framing';
import {ThreeJsView} from '../src/three-js-view';

// tslint:disable:no-any Unit test harness exercising the camera-framing plugin.

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string): void {
  if (cond) passed++;
  else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function makeStubHostAndView(
  models: THREE.Object3D[],
  bounds: {
    min: [number, number, number];
    max: [number, number, number];
    center: [number, number, number];
    radius: number;
  },
  phi = (75 * Math.PI) / 180,
): {host: any; view: any; attrs: Map<string, string>} {
  const attrs = new Map<string, string>();
  const view: any = Object.create(ThreeJsView.prototype);
  view.customTarget = null;
  view.initialCustomTarget = null;
  view.followTarget = null;
  view.targetGoal = null;
  view.bounds = bounds;
  view.initialTheta = 0;
  view.initialPhi = phi;
  view.initialDistance = 5.12;
  view.currTheta = view.targetTheta = 0;
  view.currPhi = view.targetPhi = phi;
  view.currDistance = view.targetDistance = 5.12;
  view.framedFovDeg = 30;
  view.fovDeg = 30;
  view.framingRadius = null;
  view.getModels = () => models;
  view.updateCameraTransform = () => {};
  view.requestRender = () => {};
  view.setFramedFieldOfView = () => {};
  view.jumpCameraToGoal = () => {};

  const host: any = {
    viewer: view,
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => {
      attrs.set(k, String(v));
      framingPlugin.onAttributeChanged?.(host, k, null, String(v));
    },
    removeAttribute: (k: string) => {
      attrs.delete(k);
      framingPlugin.onAttributeChanged?.(host, k, null, null);
    },
  };
  view.container = host;
  return {host, view, attrs};
}

// 1. Parser defaults to "bounds".
check(parseCameraFraming(null) === 'bounds', 'null parses to bounds');
check(parseCameraFraming('invalid') === 'bounds', 'invalid parses to bounds');
check(parseCameraFraming(' Optical ') === 'optical', 'optical parses case-insensitively');

// 2. Wide pedestal + narrower upper body (espresso-like silhouette).
const root = new THREE.Group();
const pedestal = new THREE.Mesh(new THREE.BoxGeometry(2.24, 0.08, 2.24));
pedestal.position.set(0, -0.56, 0.08);
root.add(pedestal);

const body = new THREE.Mesh(new THREE.BoxGeometry(0.70, 1.08, 0.50));
body.position.set(0, 0.02, 0.0);
root.add(body);

// Ignored giant backdrop mesh must not affect optical framing.
const ignored = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20));
ignored.position.set(0, 10, 0);
ignored.userData = {boundsIgnore: true};
root.add(ignored);

// Hidden mesh must not affect optical framing.
const hidden = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10));
hidden.position.set(0, 8, 0);
hidden.visible = false;
root.add(hidden);

const bounds = {
  min: [-1.12, -0.60, -1.04] as [number, number, number],
  max: [1.12, 0.56, 1.20] as [number, number, number],
  center: [0, -0.02, 0.08] as [number, number, number],
  radius: 1.26,
};
const {host, view} = makeStubHostAndView([root], bounds);
const corners = collectFramingCorners(view);
check(corners.length === 2 * 8 * 3, `collects only 2 visible non-ignored meshes (got ${corners.length / 24})`);

framingPlugin.onElementConnected?.(host);
check(host.__tlFramingInstalled === true, 'plugin installs sentinel on host');
check(host.framingController instanceof FramingController, 'attaches FramingController');
check(host.framingController.getMode() === 'bounds', 'default mode is bounds');
check(Math.abs(view.getCameraTarget().y - -0.02) < 1e-6, 'bounds mode keeps target at bounds.center');

// 3. Switch to optical: lowers target.y without inflating framingRadius.
host.setAttribute('camera-framing', 'optical');
const optY = view.getCameraTarget().y;
check(optY < -0.10 && optY > -0.45, `optical framing lowers target.y (got ${optY.toFixed(4)})`);
check(view.framingRadius === null, 'optical framing does not inflate framingRadius');

// 4. Panning/resetCamera returns to optical target.
view.setTarget(1, 1, 1);
view.resetCamera();
check(Math.abs(view.getCameraTarget().y - optY) < 1e-6, 'resetCamera returns to optical target');

// 5. Explicit camera-target attribute overrides optical target; removing restores it.
view.setInitialTarget([0, 0.5, 0]);
view.setTarget(0, 0.5, 0);
host.setAttribute('camera-target', '0m 0.5m 0m');
check(Math.abs(view.getCameraTarget().y - 0.5) < 1e-6, 'explicit camera-target overrides optical');
view.setInitialTarget(null);
view.setTarget(null);
host.removeAttribute('camera-target');
check(Math.abs(view.getCameraTarget().y - optY) < 1e-6, 'removing camera-target restores optical');

// 6. Switching back to bounds restores bounds.center.
host.setAttribute('camera-framing', 'bounds');
check(Math.abs(view.getCameraTarget().y - -0.02) < 1e-6, 'switching back to bounds restores bounds.center');

// 7. Symmetric cube at level elevation produces null (0 shift).
const cube = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
const sym = makeStubHostAndView(
  [cube],
  {min: [-1, -1, -1], max: [1, 1, 1], center: [0, 0, 0], radius: Math.sqrt(3)},
  Math.PI / 2,
);
const symCorners = collectFramingCorners(sym.view);
const symY = solveOpticalTargetY(symCorners, [0, 0, 0], -1, 1, 0, Math.PI / 2, 5);
check(symY === null, `symmetric cube at level phi has 0 shift (got ${symY})`);

// 8. Late connection via onSceneLoaded (e.g. shadow DOM element before onRegister).
const late = makeStubHostAndView([root], bounds);
late.attrs.set('camera-framing', 'optical');
framingPlugin.onSceneLoaded?.(late.view);
check(late.host.__tlFramingInstalled === true, 'onSceneLoaded lazily connects host');
check(Math.abs(late.view.getCameraTarget().y - optY) < 1e-6, 'late onSceneLoaded applies optical target');

console.log(`Camera framing optical tests: ${passed} passed, ${failed} failed.`);
assert.strictEqual(failed, 0);
