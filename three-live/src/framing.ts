/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional 2D optical vertical camera-framing add-on
 * (`three-live/framing`, `dist/three-live-framing.min.js`).
 */

import {registerPlugin} from './plugin';
import {
  collectFramingCorners,
  FramingController,
  framingPlugin,
  parseCameraFraming,
  solveOpticalTargetY,
} from './plugins/framing';

export type {
  CameraFramingMode,
  FramingHostElement,
} from './plugins/framing';

registerPlugin(framingPlugin);

export {
  collectFramingCorners,
  FramingController,
  framingPlugin,
  parseCameraFraming,
  solveOpticalTargetY,
};
