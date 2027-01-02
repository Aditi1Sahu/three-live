// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * @fileoverview A mesh with several materials is one entry in `viewer.meshes`:
 * it moves, hides, outlines, and highlights as one object, and its bottom,
 * physics radius, and section caps use every part.
 */

import {parseGLB} from '../src/glb-utils';
import {isSectionCapEligible} from '../src/plugins/section-caps';
import {ThreePostProcessingControllerCore} from '../src/postprocessing-core';
import {entryMeshes} from '../src/renderer-adapter';
import {THREE} from '../src/three-author';
import {ThreeJsView} from '../src/three-js-view';
import {applyMeshTransforms, installFollowHost} from '../src/view-xr-hosts';
import {XRHeightfieldPhysics} from '../src/xr/xr-physics';
import {computeMeshBottomOffset} from '../src/xr/xr-traits';

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-4;

function makeHost(): HTMLCanvasElement {
  return {
    width: 320,
    height: 240,
    clientWidth: 320,
    clientHeight: 240,
    style: {},
    getContext: () => null,
    getAttribute: () => null,
    hasAttribute: () => false,
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 320, height: 240}),
  } as unknown as HTMLCanvasElement;
}

async function main(): Promise<void> {
  const scene = new THREE.Scene();
  const mats = Array.from(
    {length: 6},
    (_, i) => new THREE.MeshStandardMaterial({color: 0x202020 * (i + 1)}),
  );
  const sofa = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mats);
  sofa.name = 'sofa';
  sofa.position.set(0, 0, -1);
  sofa.userData['xr'] = {grab: true, outline: {color: '#ff0000'}};
  const cushion = new THREE.Mesh(
    new THREE.SphereGeometry(0.1, 8, 6),
    new THREE.MeshStandardMaterial(),
  );
  cushion.name = 'cushion';
  cushion.position.set(0, 0.6, 0);
  sofa.add(cushion);
  const lamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 8, 6),
    new THREE.MeshStandardMaterial(),
  );
  lamp.name = 'lamp';
  lamp.position.set(2, 0, 0);
  scene.add(sofa, lamp);

  const data = parseGLB(scene.toGLB());
  const view = new ThreeJsView(makeHost(), makeHost(), {autoStart: false});
  await view.loadGLBData(data);
  // tslint:disable-next-line:no-any
  const v = view as any;
  const entries = (name: string) => v.meshes.filter((m: any) => m.name === name);

  check(v.meshes.length === 3, `three objects give three entries (got ${v.meshes.length})`);
  check(entries('sofa').length === 1, 'the mesh with six materials is one entry named after its node');
  const entry = entries('sofa')[0] ?? v.meshes[0];
  check(entry.primitives.length === 6, 'the entry holds all six primitives');
  check(entryMeshes(entry).length === 6, 'the entry lists its six THREE.Mesh parts');
  check(
    entryMeshes(entry).every((m: any, i: number) => m.isMesh && m.parent === entry.object3d && m.geometry.getAttribute('position').count * 3 === entry.primitives[i].positions.length),
    'parts are children of the entry object, in the order of its primitives',
  );
  check(entry.userData?.xr?.grab === true, 'the node traits are on the entry');
  check(entryMeshes(entries('lamp')[0])[0] === entries('lamp')[0].object3d, 'a mesh with one material is unchanged');

  // applyMeshTransforms by node name resolves to the owning group.
  applyMeshTransforms(v, {sofa: {position: [5, 0, -1]}});
  check(
    entryMeshes(entry).every((m: any) => near(m.matrixWorld.elements[12], 5)),
    'applyMeshTransforms by node name moves all parts of a multi-material mesh',
  );

  // followHost resolves and re-tracks multi-material node names.
  installFollowHost();
  view.follow('sofa');
  check(
    Array.isArray(v.followTarget) &&
      near(v.followTarget[0], 5) &&
      near(v.followTarget[1], 0) &&
      near(v.followTarget[2], -1),
    'follow by node name resolves a multi-material mesh',
  );
  applyMeshTransforms(v, {sofa: {position: [7, 1, -2]}});
  view.frameFollow();
  check(
    Array.isArray(v.followTarget) &&
      near(v.followTarget[0], 7) &&
      near(v.followTarget[1], 1) &&
      near(v.followTarget[2], -2),
    'frameFollow updates followTarget for a multi-material mesh',
  );
  view.follow(null);
  applyMeshTransforms(v, {sofa: {position: [5, 0, -1]}});

  // Moving the entry moves every part.
  entry.transform[12] = 3;
  v.syncMeshesToThree();
  check(
    entryMeshes(entry).every((m: any) => near(m.matrixWorld.elements[12], 3)),
    'moving the entry moves all its parts',
  );
  view.render();
  check(
    entryMeshes(entry).every((m: any) => near(m.matrixWorld.elements[12], 3)),
    'the parts stay there after a render',
  );

  // A hit on any part maps to the entry.
  check(
    entryMeshes(entry).every((m: any) => v.meshes[m.userData.__tlMeshIndex] === entry),
    'each part points at the entry for hit tests',
  );
  check(v.meshes[entries('lamp')[0].object3d.userData.__tlMeshIndex]?.name === 'lamp', 'later meshes keep the right index');
  const origRaycastRaw = v.raycastRaw;
  const part0 = entryMeshes(entry)[0];
  let hit: any = null;
  v.raycastRaw = () => ({
    hit: {point: new THREE.Vector3(3, 0, -1), face: null, distance: 1},
    mesh: part0,
    meshIndex: part0.userData.__tlMeshIndex,
    rect: {left: 0, top: 0, width: 320, height: 240},
  });
  try {
    hit = view.raycastFromScreenPoint(160, 120);
  } finally {
    v.raycastRaw = origRaycastRaw;
  }
  check(
    hit?.meshName === 'sofa' &&
      hit?.extras?.xr?.grab === true &&
      hit?.extras?.__tlMeshIndex === undefined,
    'raycastFromScreenPoint returns sanitized parent-node extras for a multi-material part',
  );

  // Hide and show.
  entry.visible = false;
  v.syncMeshesToThree();
  check(entry.object3d.visible === false, 'hiding the entry hides the whole object');
  entry.visible = true;
  v.syncMeshesToThree();
  check(entry.object3d.visible === true, 'showing it brings the whole object back');

  // A material change reaches the part that uses it.
  const highlighted = () =>
    entryMeshes(entry).filter((m: any) => m.material.emissive?.getHex() !== 0).length;
  check(highlighted() === 0, 'nothing is highlighted at first');
  view.setSelectedMeshes(['sofa']);
  check(highlighted() === 6, `selecting the node highlights all parts (got ${highlighted()})`);
  view.setSelectedMeshes([entryMeshes(entry)[1].name]);
  check(highlighted() === 1, 'one part can still be selected by its own name');
  view.setSelectedMeshes([]);

  // Outline every part.
  const pp = new ThreePostProcessingControllerCore(THREE as any);
  const count = pp.renderOutlines(
    v,
    {autoClear: true, render() {}} as any,
    new THREE.PerspectiveCamera(),
    320,
    240,
    (e: any) => e.meshParts ?? e.object3d,
    null,
  );
  check(count === 6, `the outline covers all six parts (got ${count})`);

  // Bottom and section caps look at every part, whatever the order.
  const reversed = {...entry, primitives: [...entry.primitives].reverse()};
  check(
    near(computeMeshBottomOffset(entry, [1, 1, 1]), 0.5) && near(computeMeshBottomOffset(reversed, [1, 1, 1]), 0.5),
    'the bottom of the object is the lowest part',
  );
  const small = {...entries('lamp')[0].primitives[0]};
  const ball = {...entry, primitives: [small, ...entry.primitives]};
  // tslint:disable-next-line:no-any
  const radius = (new XRHeightfieldPhysics() as any).getOrCreateBody(ball).radius;
  check(near(radius, Math.sqrt(0.75)), `the physics radius covers every part (got ${radius})`);
  check(isSectionCapEligible(entry, data.gltf), 'an opaque object gets section caps');
  entryMeshes(entry)[0].material.transparent = true;
  check(isSectionCapEligible(entry, data.gltf), 'so does one with a glass part');
  for (const m of entryMeshes(entry)) m.material.transparent = true;
  check(!isSectionCapEligible(entry, data.gltf), 'an object made only of glass does not');

  // entry.extras omits internal __tl* fields and falls back to merged group.userData
  // when gltfNode.extras is absent.
  const hasTlKey = (obj: unknown): boolean =>
    Boolean(obj && Object.keys(obj as object).some((k) => k.startsWith('__tl')));
  check(
    !hasTlKey(entries('lamp')[0].extras),
    `a mesh without extras does not inherit __tl* tags (got ${JSON.stringify(entries('lamp')[0].extras)})`,
  );
  const stripped = {
    ...data,
    gltf: {
      ...data.gltf,
      nodes: data.gltf.nodes?.map((n: any) => {
        const copy = {...n};
        delete copy.extras;
        return copy;
      }),
    },
  };
  const view2 = new ThreeJsView(makeHost(), makeHost(), {autoStart: false});
  await view2.loadGLBData(stripped);
  const sofa2 = (view2 as any).meshes.find((m: any) => m.name === 'sofa');
  const lamp2 = (view2 as any).meshes.find((m: any) => m.name === 'lamp');
  check(
    sofa2?.extras?.xr?.grab === true && sofa2?.extras?.__tlMeshIndex === undefined,
    'extras fallback merges group.userData without __tl* tags when gltfNode.extras is absent',
  );
  check(
    !hasTlKey(lamp2?.extras) && !hasTlKey(sofa2?.extras),
    `extras fallback omits __tl* tags (lamp=${JSON.stringify(lamp2?.extras)}, sofa=${JSON.stringify(sofa2?.extras)})`,
  );
  view2.dispose();

  view.dispose();
  console.log(`multi_material_node_test: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
