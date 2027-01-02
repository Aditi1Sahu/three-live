/*
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package com.google.threelive.filament

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * The studio that scenes without an environment of their own are lit by and reflect. It is web's,
 * baked from `three-live/src/environment-scene.ts` by `scripts/bake_studio_environment.mjs`, which
 * describes the file.
 */
internal object StudioEnvironment {
  /** Size of the cubemap's sharpest level in texels. Each of the [LEVELS] is half of the last. */
  const val SIZE = 128
  const val LEVELS = 5

  private const val BANDS = 9
  private const val ONE = 0x3C00.toShort()

  private val file: ByteBuffer by lazy {
    val stream =
      checkNotNull(StudioEnvironment::class.java.getResourceAsStream(PATH)) { "$PATH is missing" }
    ByteBuffer.wrap(stream.use { it.readBytes() }).order(ByteOrder.LITTLE_ENDIAN)
  }

  private const val PATH = "/com/google/threelive/filament/studio.bin"

  /** Three bands of irradiance, as `IndirectLight.Builder.irradiance(3, ...)` takes them. */
  val irradiance: FloatArray by lazy { FloatArray(BANDS * 3) { file.getFloat(it / 3 * 4) } }

  /** The six faces of a [level] as RGBA half floats. Filament has no cubemap format for gray. */
  fun level(level: Int): ByteBuffer {
    var start = BANDS * 4
    for (i in 0 until level) start += texels(i) * 2
    val out = ByteBuffer.allocateDirect(texels(level) * 8).order(ByteOrder.nativeOrder())
    for (i in 0 until texels(level)) {
      val light = file.getShort(start + i * 2)
      out.putShort(light).putShort(light).putShort(light).putShort(ONE)
    }
    out.rewind()
    return out
  }

  private fun texels(level: Int): Int = (SIZE shr level).let { 6 * it * it }
}
