/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

// Bakes the viewer's studio (`three-live/src/environment-scene.ts`) for the Android renderer, so
// that it reflects the same room as web.
//
//   node scripts/bake_studio_environment.mjs          writes the file
//   node scripts/bake_studio_environment.mjs --check  fails if the file is out of date
//
// The file is little-endian: 9 f32 of irradiance (Filament's pre-scaled spherical
// harmonics), then one f16 per texel for each size in SIZES and each face (+X -X +Y -Y +Z -Z), from
// sharp to rough. The studio has no colors, so one channel is enough.

import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'mobile/android-filament/src/main/resources/com/google/threelive/filament/studio.bin');
const SIZES = [128, 64, 32, 16, 8];
const SAMPLES = 512;
// Web blurs its sharpest reflection this much, in radians (`PMREMGenerator.fromScene(scene, 0.04)`).
const SIGMA = 0.04;

/** Everything in the studio as axis-aligned boxes: [center, half size, rotation about Y, light]. */
async function loadStudio() {
  const folder = mkdtempSync(join(tmpdir(), 'studio-'));
  try {
    const file = join(folder, 'studio.cjs');
    createRequire(import.meta.url)('esbuild').buildSync({
      entryPoints: [join(ROOT, 'three-live/src/environment-scene.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: file,
      logLevel: 'error',
    });
    const {createStudioEnvironmentScene} = createRequire(import.meta.url)(file);
    const {scene, dispose} = createStudioEnvironmentScene('neutral');
    scene.updateMatrixWorld(true);
    const studio = {boxes: [], lamp: null};
    scene.traverse((o) => {
      const at = [o.matrixWorld.elements[12], o.matrixWorld.elements[13], o.matrixWorld.elements[14]];
      if (o.isPointLight) {
        studio.lamp = {at, intensity: o.intensity, distance: o.distance};
      } else if (o.isMesh) {
        studio.boxes.push({
          at,
          half: [o.scale.x / 2, o.scale.y / 2, o.scale.z / 2],
          cos: Math.cos(o.rotation.y),
          sin: Math.sin(o.rotation.y),
          glow: o.material.isMeshBasicMaterial ? o.material.color.r : 0,
          inside: o.material.side === 1,
        });
      }
    });
    dispose();
    return studio;
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** How bright the studio is from the origin in direction (x, y, z). */
function radiance({boxes, lamp}, x, y, z) {
  let nearest = Infinity;
  let hit = null;
  let axis = 0;
  let sign = 1;
  for (const box of boxes) {
    // Into the box's own space.
    const ox = -(box.cos * box.at[0] - box.sin * box.at[2]);
    const oy = -box.at[1];
    const oz = -(box.sin * box.at[0] + box.cos * box.at[2]);
    const o = [ox, oy, oz];
    const d = [box.cos * x - box.sin * z, y, box.sin * x + box.cos * z];
    let enter = -Infinity;
    let leave = Infinity;
    let enterAxis = 0;
    let leaveAxis = 0;
    for (let i = 0; i < 3; i++) {
      const inv = 1 / (d[i] || 1e-12);
      let a = (-box.half[i] - o[i]) * inv;
      let b = (box.half[i] - o[i]) * inv;
      if (a > b) [a, b] = [b, a];
      if (a > enter) [enter, enterAxis] = [a, i];
      if (b < leave) [leave, leaveAxis] = [b, i];
    }
    if (enter > leave || leave < 0) continue;
    const t = box.inside ? leave : enter;
    if (t <= 1e-4 || t >= nearest) continue;
    nearest = t;
    hit = box;
    axis = box.inside ? leaveAxis : enterAxis;
    sign = d[axis] > 0 ? -1 : 1;
  }
  if (!hit) return 0;
  if (hit.glow) return hit.glow;
  // White, fully rough, and lit by the one lamp, as three.js does it.
  const n = [0, 0, 0];
  n[axis] = sign;
  const nx = hit.cos * n[0] + hit.sin * n[2];
  const nz = -hit.sin * n[0] + hit.cos * n[2];
  const lx = lamp.at[0] - x * nearest;
  const ly = lamp.at[1] - y * nearest;
  const lz = lamp.at[2] - z * nearest;
  const far = Math.hypot(lx, ly, lz);
  const facing = (nx * lx + n[1] * ly + nz * lz) / far;
  if (facing <= 0) return 0;
  const fade = Math.max(0, Math.min(1, 1 - (far / lamp.distance) ** 4));
  return (lamp.intensity * fade * fade * facing) / Math.max(far * far, 0.01) / Math.PI;
}

const FACES = [
  (u, v) => [1, -v, -u],
  (u, v) => [-1, -v, u],
  (u, v) => [u, 1, v],
  (u, v) => [u, -1, -v],
  (u, v) => [u, -v, 1],
  (u, v) => [-u, -v, -1],
];

/** Calls `f(direction, solid angle, index)` for each texel of a cubemap. */
function eachTexel(size, f) {
  let index = 0;
  for (const face of FACES) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = face((2 * (x + 0.5)) / size - 1, (2 * (y + 0.5)) / size - 1);
        const length = Math.hypot(...d);
        f(d.map((c) => c / length), 4 / (size * size) / length ** 3, index++);
      }
    }
  }
}

/** Two directions at right angles to `n` and each other. */
function frame(n) {
  const up = Math.abs(n[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0];
  const t = [up[1] * n[2] - up[2] * n[1], up[2] * n[0] - up[0] * n[2], up[0] * n[1] - up[1] * n[0]];
  const length = Math.hypot(...t);
  const s = t.map((c) => c / length);
  return [s, [n[1] * s[2] - n[2] * s[1], n[2] * s[0] - n[0] * s[2], n[0] * s[1] - n[1] * s[0]]];
}

const halton = (i, base) => {
  let r = 0;
  for (let f = 1 / base; i > 0; i = Math.floor(i / base), f /= base) r += f * (i % base);
  return r;
};
const POINTS = Array.from({length: SAMPLES}, (_, i) => [halton(i + 1, 2), halton(i + 1, 3)]);

/** What a surface of the given roughness reflects when its reflection points along `n`. */
function reflected(studio, n, roughness) {
  const [s, t] = frame(n);
  const alpha2 = roughness ** 4;
  let sum = 0;
  let total = 0;
  for (const [a, b] of POINTS) {
    let z;
    let weight;
    if (roughness === 0) {
      z = Math.cos(SIGMA * Math.sqrt(-2 * Math.log(1 - a * 0.999)));
      weight = 1;
    } else {
      // GGX, looking straight down at the surface.
      const h = Math.sqrt((1 - a) / (1 + (alpha2 - 1) * a));
      z = 2 * h * h - 1;
      if (z <= 0) continue;
      weight = z;
    }
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const x = r * Math.cos(2 * Math.PI * b);
    const y = r * Math.sin(2 * Math.PI * b);
    sum += weight * radiance(
      studio,
      x * s[0] + y * t[0] + z * n[0],
      x * s[1] + y * t[1] + z * n[1],
      x * s[2] + y * t[2] + z * n[2],
    );
    total += weight;
  }
  return sum / total;
}

/** Irradiance over pi as 9 factors: of 1, y, z, x, xy, yz, 3z^2-1, xz, and x^2-y^2. */
function irradiance(studio) {
  const scale = [0.25, 0.5, 0.5, 0.5, 15 / 16, 15 / 16, 5 / 64, 15 / 16, 15 / 64].map((k) => k / Math.PI);
  const out = new Float64Array(9);
  eachTexel(256, ([x, y, z], angle) => {
    const light = radiance(studio, x, y, z) * angle;
    [1, y, z, x, x * y, y * z, 3 * z * z - 1, x * z, x * x - y * y].forEach((p, i) => {
      out[i] += light * p * scale[i];
    });
  });
  return out;
}

function toHalf(value) {
  const bits = new Uint32Array(new Float32Array([value]).buffer)[0];
  const exponent = ((bits >>> 23) & 255) - 112;
  return exponent <= 0 ? 0 : Math.min(0x7bff, (exponent << 10) | ((bits >>> 13) & 1023));
}

const studio = await loadStudio();
const texels = SIZES.reduce((n, size) => n + 6 * size * size, 0);
const file = Buffer.alloc(36 + 2 * texels);
irradiance(studio).forEach((value, i) => file.writeFloatLE(value, 4 * i));
let at = 36;
SIZES.forEach((size, level) => {
  // The roughness that Filament looks up in this level.
  const roughness = 1 - Math.sqrt(1 - level / (SIZES.length - 1));
  eachTexel(size, (n) => {
    file.writeUInt16LE(toHalf(reflected(studio, n, roughness)), at);
    at += 2;
  });
});

if (process.argv.includes('--check')) {
  const old = existsSync(OUT) ? readFileSync(OUT) : Buffer.alloc(0);
  // Math functions differ a little between versions of Node.
  let same = old.length === file.length;
  for (let i = 0; same && i < 9; i++) same = Math.abs(old.readFloatLE(4 * i) - file.readFloatLE(4 * i)) < 1e-3;
  for (let i = 36; same && i < file.length; i += 2) same = Math.abs(old.readUInt16LE(i) - file.readUInt16LE(i)) <= 32;
  if (!same) {
    console.error('The studio changed. Run `node scripts/bake_studio_environment.mjs` and commit the file.');
    process.exit(1);
  }
  console.log('The baked studio is up to date.');
} else {
  writeFileSync(OUT, file);
  console.log(`Wrote ${OUT}: irradiance ${[...irradiance(studio)].map((v) => v.toFixed(3)).join(' ')}`);
}
