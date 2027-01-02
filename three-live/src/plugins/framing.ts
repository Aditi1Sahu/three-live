/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional 2D optical vertical camera-framing add-on
 * (`three-live/framing`, `dist/three-live-framing.min.js`) built on the shared
 * `ThreeLivePlugin` contract with 0 B added to core `<three-live>` bundles.
 *
 * When `camera-framing="optical"` is set on `<three-live>` (and no explicit
 * `camera-target` is authored), solves for an initial `cameraTarget.y` clamped
 * to `[bounds.min.y, bounds.max.y]` so the projected vertical top and bottom
 * of the model's visible per-mesh world-space AABBs are equidistant from the
 * viewport vertical midpoint. Default remains `"bounds"` (3D bounding-box
 * center, matching `<model-viewer>`).
 */

import {type ThreeLivePlugin} from '../plugin';

// tslint:disable:no-any Viewer/DOM interop types.

export type CameraFramingMode = 'bounds' | 'optical';

export interface FramingHostElement extends HTMLElement {
  viewer?: any;
  cameraFraming?: CameraFramingMode;
  framingController?: FramingController;
  __tlFramingInstalled?: boolean;
}

export const OBSERVED_ATTRS = ['camera-framing'] as const;
const WATCHED_ATTRS = [
  'camera-framing',
  'camera-target',
  'camera-orbit',
  'camera-fit-fill',
];
const EPS = 1e-5;

export function parseCameraFraming(
  raw: string | null | undefined,
): CameraFramingMode {
  return String(raw ?? '').trim().toLowerCase() === 'optical'
    ? 'optical'
    : 'bounds';
}

function hasExplicitCameraTarget(host: FramingHostElement): boolean {
  const raw = String(host.getAttribute?.('camera-target') ?? '')
    .trim()
    .toLowerCase();
  if (!raw || raw === 'auto') return false;
  return !raw.split(/\s+/).every((part) => part === 'auto');
}

function pushWorldBoxCorners(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  m: ArrayLike<number> | undefined,
  out: number[],
): void {
  if (!m || m.length < 16) {
    for (let k = 0; k < 8; k++) {
      out.push(k & 1 ? maxX : minX, k & 2 ? maxY : minY, k & 4 ? maxZ : minZ);
    }
    return;
  }
  let wx0 = Infinity;
  let wy0 = Infinity;
  let wz0 = Infinity;
  let wx1 = -Infinity;
  let wy1 = -Infinity;
  let wz1 = -Infinity;
  for (let k = 0; k < 8; k++) {
    const x = k & 1 ? maxX : minX;
    const y = k & 2 ? maxY : minY;
    const z = k & 4 ? maxZ : minZ;
    const wx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    const wy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    const wz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    if (wx < wx0) wx0 = wx;
    if (wy < wy0) wy0 = wy;
    if (wz < wz0) wz0 = wz;
    if (wx > wx1) wx1 = wx;
    if (wy > wy1) wy1 = wy;
    if (wz > wz1) wz1 = wz;
  }
  for (let k = 0; k < 8; k++) {
    out.push(k & 1 ? wx1 : wx0, k & 2 ? wy1 : wy0, k & 4 ? wz1 : wz0);
  }
}

/**
 * Collects packed world-space AABB corners (`[x, y, z, ...]`) for all visible
 * meshes in `viewer`'s loaded models, respecting `userData.boundsIgnore`.
 */
export function collectFramingCorners(viewer: any): Float64Array {
  const roots: any[] =
    typeof viewer?.getModels === 'function'
      ? viewer.getModels()
      : viewer?.scene
        ? [viewer.scene]
        : [];
  const raw: number[] = [];
  const visit = (obj: any): void => {
    if (!obj || obj.visible === false) return;
    const ud = obj.userData;
    if (ud?.boundsIgnore === true || ud?.xr?.boundsIgnore === true) return;
    if (obj.isMesh && obj.geometry) {
      let bb: any = null;
      if (obj.isInstancedMesh && (obj.count ?? 0) > 0) {
        if (!obj.boundingBox) obj.computeBoundingBox?.();
        bb = obj.boundingBox;
      }
      if (!bb) {
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox?.();
        bb = obj.geometry.boundingBox;
      }
      if (
        bb?.min &&
        bb?.max &&
        bb.min.x <= bb.max.x &&
        bb.min.y <= bb.max.y &&
        bb.min.z <= bb.max.z
      ) {
        pushWorldBoxCorners(
          bb.min.x,
          bb.min.y,
          bb.min.z,
          bb.max.x,
          bb.max.y,
          bb.max.z,
          obj.matrixWorld?.elements,
          raw,
        );
      }
    }
    const children = obj.children;
    if (Array.isArray(children)) {
      for (let i = 0; i < children.length; i++) visit(children[i]);
    }
  };
  for (const root of roots) {
    root?.updateMatrixWorld?.(true);
    visit(root);
  }
  return new Float64Array(raw);
}

/**
 * Solves for `target.y` (clamped to `[minY, maxY]`) such that the projected
 * vertical top and bottom of `corners` are equidistant from NDC `y = 0`.
 * `theta` is azimuth around `+Y` and `phi` is polar angle from `+Y` zenith
 * (Three.js / `<three-live>` spherical convention). Returns `null` when no
 * shift is needed or the camera cannot frame `corners`.
 */
export function solveOpticalTargetY(
  corners: Float64Array,
  boundsCenter: readonly [number, number, number],
  minY: number,
  maxY: number,
  theta: number,
  phi: number,
  distance: number,
): number | null {
  const sinP = Math.sin(phi);
  const cosP = Math.cos(phi);
  if (
    Math.abs(sinP) < 1e-4 ||
    !Number.isFinite(distance) ||
    distance <= 1e-4 ||
    corners.length === 0
  ) {
    return null;
  }
  const [cx, cy, cz] = boundsCenter;
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const dx = sinP * sinT;
  const dy = cosP;
  const dz = sinP * cosT;
  const ux = -cosP * sinT;
  const uy = sinP;
  const uz = -cosP * cosT;
  let ty = cy;
  for (let it = 0; it < 3; it++) {
    const ex = cx + distance * dx;
    const ey = ty + distance * dy;
    const ez = cz + distance * dz;
    let minR = Infinity;
    let maxR = -Infinity;
    for (let i = 0; i < corners.length; i += 3) {
      const vx = corners[i]! - ex;
      const vy = corners[i + 1]! - ey;
      const vz = corners[i + 2]! - ez;
      const depth = -(vx * dx + vy * dy + vz * dz);
      if (depth <= 1e-4) return null;
      const r = (vx * ux + vy * uy + vz * uz) / depth;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
    const mid = 0.5 * (minR + maxR);
    if (Math.abs(mid) < 1e-4) break;
    ty = Math.max(minY, Math.min(maxY, ty + (mid * distance) / uy));
  }
  return Math.abs(ty - cy) > 1e-4 ? ty : null;
}

/** Per-element optical framing controller attached by `framingPlugin`. */
export class FramingController {
  private corners: Float64Array | null = null;
  private baseOrbit: {theta: number; phi: number; radius: number} | null = null;
  private lastApplied: [number, number, number] | null = null;
  private observer: MutationObserver | null = null;

  constructor(private readonly host: FramingHostElement) {
    if (
      typeof MutationObserver !== 'undefined' &&
      typeof Node !== 'undefined' &&
      host instanceof Node
    ) {
      this.observer = new MutationObserver((records) => {
        for (const r of records) {
          if (
            r.attributeName === 'camera-orbit' ||
            r.attributeName === 'camera-fit-fill'
          ) {
            this.baseOrbit = null;
          }
        }
        this.sync();
      });
      this.observer.observe(host, {
        attributes: true,
        attributeFilter: WATCHED_ATTRS,
      });
    }
  }

  public getMode(): CameraFramingMode {
    return parseCameraFraming(this.host.getAttribute?.('camera-framing'));
  }

  public setMode(mode: CameraFramingMode | string | null | undefined): void {
    const next = parseCameraFraming(mode);
    if (this.host.getAttribute?.('camera-framing') !== next) {
      this.host.setAttribute?.('camera-framing', next);
    }
    this.sync();
  }

  public onSceneLoaded(viewer: any): void {
    this.corners = null;
    this.baseOrbit = viewer?.getCameraOrbit?.() ?? null;
    this.lastApplied = null;
    this.sync(viewer);
  }

  public onClearScene(): void {
    this.corners = null;
    this.baseOrbit = null;
    this.lastApplied = null;
  }

  public invalidateOrbit(): void {
    this.baseOrbit = null;
  }

  private matchesLast(t: readonly number[] | null | undefined): boolean {
    const last = this.lastApplied;
    return Boolean(
      last &&
        t &&
        t.length >= 3 &&
        Math.abs(t[0]! - last[0]) < EPS &&
        Math.abs(t[1]! - last[1]) < EPS &&
        Math.abs(t[2]! - last[2]) < EPS,
    );
  }

  private clearApplied(viewer: any, explicit: boolean, cur: any): void {
    if (!this.lastApplied) return;
    if (!explicit) {
      viewer.setInitialTarget?.(null);
      if (this.matchesLast(cur)) {
        viewer.setTarget?.(null);
        viewer.requestRender?.();
      }
    }
    this.lastApplied = null;
  }

  public sync(viewerOverride?: any): void {
    const viewer = viewerOverride ?? this.host.viewer;
    if (!viewer) return;
    const mode = this.getMode();
    const explicit = hasExplicitCameraTarget(this.host);
    const cur = viewer.getTarget?.() ?? null;
    if (mode !== 'optical' || explicit) {
      this.clearApplied(viewer, explicit, cur);
      return;
    }
    if (cur !== null && !this.matchesLast(cur)) return;
    const b = viewer.bounds;
    if (!b || !(b.radius > 1e-6)) {
      this.clearApplied(viewer, false, cur);
      return;
    }
    const orbit = (this.baseOrbit ??= viewer.getCameraOrbit?.() ?? null);
    if (!orbit) return;
    this.corners ??= collectFramingCorners(viewer);
    const ty = solveOpticalTargetY(
      this.corners,
      b.center,
      b.min[1],
      b.max[1],
      orbit.theta,
      orbit.phi,
      orbit.radius,
    );
    if (ty === null) {
      this.clearApplied(viewer, false, cur);
      return;
    }
    const next: [number, number, number] = [b.center[0], ty, b.center[2]];
    this.lastApplied = next;
    viewer.setInitialTarget?.(next);
    viewer.setTarget?.(next);
    viewer.jumpCameraToGoal?.({render: false});
    viewer.requestRender?.();
  }

  public dispose(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.corners = null;
    this.baseOrbit = null;
    this.lastApplied = null;
  }
}

const controllers = new WeakMap<object, FramingController>();
const viewerToHost = new WeakMap<object, FramingHostElement>();

function ensureController(host: FramingHostElement): FramingController {
  let ctrl = controllers.get(host);
  if (!ctrl) {
    ctrl = new FramingController(host);
    controllers.set(host, ctrl);
  }
  return ctrl;
}

function controllerForViewer(viewer: any): FramingController | null {
  if (!viewer || typeof viewer !== 'object') return null;
  const cached = viewerToHost.get(viewer);
  if (cached) return ensureController(cached);
  const host = viewer.container as FramingHostElement | undefined;
  if (host && typeof host === 'object') {
    if (!host.__tlFramingInstalled) framingPlugin.onElementConnected?.(host);
    viewerToHost.set(viewer, host);
    return ensureController(host);
  }
  return null;
}

/** Optional `<three-live>` / `<xr-live>` optical vertical camera-framing plugin. */
export const framingPlugin: ThreeLivePlugin = {
  name: 'three-live-framing',
  observedAttributes: OBSERVED_ATTRS,
  elementProperties: {
    cameraFraming: {
      get(this: FramingHostElement): CameraFramingMode {
        return parseCameraFraming(this.getAttribute?.('camera-framing'));
      },
      set(
        this: FramingHostElement,
        v: CameraFramingMode | string | null | undefined,
      ): void {
        if (!this.__tlFramingInstalled) framingPlugin.onElementConnected?.(this);
        ensureController(this).setMode(v);
      },
    },
  },
  onRegister(): void {
    if (typeof document === 'undefined') return;
    document
      .querySelectorAll?.('three-live, xr-live')
      .forEach((node) => framingPlugin.onElementConnected?.(node));
  },
  onElementConnected(host: unknown): void {
    const el = host as FramingHostElement | null;
    if (!el || typeof el !== 'object' || el.__tlFramingInstalled) return;
    el.__tlFramingInstalled = true;
    const ctrl = ensureController(el);
    Object.defineProperty(el, 'framingController', {
      configurable: true,
      get: () => ensureController(el),
    });
    if (el.viewer) {
      viewerToHost.set(el.viewer, el);
      if (el.viewer.bounds?.radius > 1e-6) ctrl.onSceneLoaded(el.viewer);
    }
  },
  onElementDisconnected(host: unknown): void {
    const el = host as FramingHostElement | null;
    if (!el || typeof el !== 'object') return;
    const ctrl = controllers.get(el);
    if (ctrl) {
      controllers.delete(el);
      ctrl.dispose();
    }
    el.__tlFramingInstalled = false;
  },
  onAttributeChanged(host: unknown, name: string): void {
    const el = host as FramingHostElement | null;
    if (!el || typeof el !== 'object') return;
    if (!el.__tlFramingInstalled) framingPlugin.onElementConnected?.(el);
    const ctrl = ensureController(el);
    if (name === 'camera-orbit' || name === 'camera-fit-fill') {
      ctrl.invalidateOrbit();
    }
    ctrl.sync();
  },
  onSceneLoaded(viewer: any): void {
    controllerForViewer(viewer)?.onSceneLoaded(viewer);
  },
  onClearScene(viewer: any): void {
    controllerForViewer(viewer)?.onClearScene();
  },
};
