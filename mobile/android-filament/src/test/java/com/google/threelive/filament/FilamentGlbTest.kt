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

import com.google.threelive.GltfSceneIndex
import com.google.threelive.XRLiveSceneCoreHelper
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FilamentGlbTest {
  private val box = """"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}]"""
  private val bounds = """{"componentType":5126,"count":3,"type":"VEC3","min":[-1,-1,-1],"max":[1,1,1]}"""

  private fun glb(json: String, bin: ByteArray): ByteBuffer {
    val text = json.toByteArray().let { it + ByteArray((4 - it.size % 4) % 4) { ' '.code.toByte() } }
    val out = ByteBuffer.allocate(28 + text.size + bin.size).order(ByteOrder.LITTLE_ENDIAN)
    out.putInt(0x46546C67).putInt(2).putInt(out.capacity())
    out.putInt(text.size).putInt(0x4E4F534A).put(text)
    out.putInt(bin.size).putInt(0x004E4942).put(bin)
    out.rewind()
    return out
  }

  private fun rewrite(glb: ByteBuffer): FilamentGlb? =
    FilamentGlb.rewrite(glb, GltfSceneIndex.fromGlb(glb)!!)

  /** Three copies, at x = 0, 10, and 20, each with a color. */
  private fun instancedScene(): ByteBuffer {
    val bin = ByteBuffer.allocate(72).order(ByteOrder.LITTLE_ENDIAN)
    for (x in listOf(0f, 10f, 20f)) bin.putFloat(x).putFloat(0f).putFloat(0f)
    for (c in listOf(1f, 0.5f, 0f)) bin.putFloat(c).putFloat(1f).putFloat(1f)
    return glb(
      """{"asset":{"version":"2.0"},"extensionsUsed":["EXT_mesh_gpu_instancing"],
        "extensionsRequired":["EXT_mesh_gpu_instancing"],
        "scenes":[{"nodes":[0]}],"scene":0,
        "nodes":[{"name":"Balls","mesh":0,"children":[1],"extensions":{"EXT_mesh_gpu_instancing":
          {"attributes":{"TRANSLATION":1,"_COLOR_0":2}}}},{"name":"Child"}],
        $box,"accessors":[$bounds,
          {"bufferView":0,"componentType":5126,"count":3,"type":"VEC3"},
          {"bufferView":1,"componentType":5126,"count":3,"type":"VEC3"}],
        "bufferViews":[{"buffer":0,"byteLength":36},{"buffer":0,"byteOffset":36,"byteLength":36}],
        "buffers":[{"byteLength":72}]}""",
      bin.array(),
    )
  }

  @Test
  fun eachCopyBecomesANode() {
    val source = instancedScene()
    val out = rewrite(source)!!
    assertEquals(mapOf(0 to 3), out.copies)
    val scene = GltfSceneIndex.fromGlb(out.glb)!!
    assertEquals(
      listOf("three-live:0", "three-live:1", "three-live:0:0", "three-live:0:1", "three-live:0:2"),
      scene.nodeNames.toList(),
    )
    assertEquals(listOf(-1, 0, 0, 0, 0), scene.parents.toList())
    // The node keeps its place, and only its copies have the mesh.
    assertEquals(listOf(-1, -1, 0, 0, 0), scene.nodeMesh.toList())
    assertEquals(10.0, scene.computeNodeWorldMatrix(3)!![12], 1e-6)
    assertFalse(XRLiveSceneCoreHelper.extractGlbJsonChunk(out.glb)!!.contains("gpu_instancing"))
    assertArrayEquals(
      XRLiveSceneCoreHelper.extractGlbBinaryChunk(source),
      XRLiveSceneCoreHelper.extractGlbBinaryChunk(out.glb),
    )
  }

  @Test
  fun theCameraFramesEveryCopy() {
    val source = instancedScene()
    val out = rewrite(source)!!
    assertEquals(listOf("Balls", "Child"), out.measured.nodeNames.toList().take(2))
    assertEquals(21.0, out.measured.computeSceneBoundingBox()!!.second[0], 1e-6)
  }

  @Test
  fun copiesKeepTheirColors() {
    val colors = GltfSceneIndex.fromGlb(instancedScene())!!.gpuInstanceColorsOfNode(0)!!
    assertArrayEquals(doubleArrayOf(1.0, 1.0, 1.0, 0.5, 1.0, 1.0, 0.0, 1.0, 1.0), colors, 1e-6)
  }

  private fun roots(vararg names: String): ByteBuffer {
    val nodes = names.joinToString(",") { """{"name":"$it","mesh":0}""" }
    return glb(
      """{"asset":{"version":"2.0"},"scenes":[{"nodes":[${names.indices.joinToString(",")}]}],
        "nodes":[$nodes],$box,"accessors":[$bounds]}""",
      ByteArray(4),
    )
  }

  @Test
  fun topLevelNodesThatLookAlikeGetNamesOfTheirOwn() {
    for (names in listOf(arrayOf("", ""), arrayOf("Tree", "Tree"), arrayOf("Tree", ""))) {
      val out = rewrite(roots(*names))
      assertNotNull(out)
      val scene = GltfSceneIndex.fromGlb(out!!.glb)!!
      assertEquals(listOf("three-live:0", "three-live:1"), scene.nodeNames.toList())
      assertTrue(out.copies.isEmpty())
    }
  }

  @Test
  fun otherScenesAreLeftAlone() {
    assertNull(rewrite(roots("Tree", "House")))
    assertNull(rewrite(roots("")))
  }
}
