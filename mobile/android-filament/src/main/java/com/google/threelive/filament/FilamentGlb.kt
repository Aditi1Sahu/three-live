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
import com.google.threelive.MiniJson
import com.google.threelive.XRLiveSceneCoreHelper
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * A scene rewritten so that Filament's glTF loader can show it, for the two things it can't do:
 *
 * - It draws one copy of a mesh with `EXT_mesh_gpu_instancing`. Here each copy is a node of its own,
 *   and they share the mesh.
 * - It adds a scene's top-level nodes in no particular order, so nodes without a name of their own
 *   can't be told apart. Here every node is named after its index.
 */
internal class FilamentGlb
private constructor(
  val glb: ByteBuffer,
  /** The same scene with its own names, for measuring: [GltfSceneIndex] ignores instancing. */
  val measured: GltfSceneIndex,
  /** How many copies each node with instancing has. */
  val copies: Map<Int, Int>,
) {
  companion object {
    fun nodeName(node: Int): String = "three-live:$node"

    fun copyName(node: Int, copy: Int): String = "three-live:$node:$copy"

    /** Returns `null` if Filament can load [glb] as it is, or if [glb] can't be read. */
    fun rewrite(glb: ByteBuffer, index: GltfSceneIndex): FilamentGlb? {
      val instanced =
        (0 until index.nodeCount).filter { !index.gpuInstancesOfNode(it).isNullOrEmpty() }
      if (instanced.isEmpty() && !hasUnclearRoots(index)) return null
      val json = XRLiveSceneCoreHelper.extractGlbJsonChunk(glb) ?: return null
      val root = mutableMap(MiniJson.parseObjectOrNull(json)) ?: return null
      val nodes = (MiniJson.asList(root["nodes"]) ?: return null).toMutableList()
      if (nodes.size != index.nodeCount) return null
      root["nodes"] = nodes

      val copies = HashMap<Int, Int>()
      val copyNames = HashMap<Int, String>()
      for (i in instanced) {
        val node = mutableMap(nodes[i]) ?: continue
        val mesh = node["mesh"] ?: continue
        if (node["skin"] != null) continue
        val matrices = index.gpuInstancesOfNode(i) ?: continue
        val children = MiniJson.asList(node["children"]).orEmpty().toMutableList()
        matrices.forEachIndexed { k, matrix ->
          copyNames[nodes.size] = copyName(i, k)
          children.add(nodes.size.toDouble())
          val copy = linkedMapOf<String, Any?>("mesh" to mesh, "matrix" to matrix.toList())
          node["weights"]?.let { copy["weights"] = it }
          nodes.add(copy)
        }
        node.remove("mesh")
        node["children"] = children
        mutableMap(node["extensions"])?.let {
          it.remove(INSTANCING)
          if (it.isEmpty()) node.remove("extensions") else node["extensions"] = it
        }
        nodes[i] = node
        copies[i] = matrices.size
      }
      for (key in listOf("extensionsUsed", "extensionsRequired")) {
        val rest = (MiniJson.asList(root[key]) ?: continue).filter { it != INSTANCING }
        if (rest.isEmpty()) root.remove(key) else root[key] = rest
      }
      val measured = GltfSceneIndex(MiniJson.stringify(root))

      for (i in nodes.indices) {
        val node = mutableMap(nodes[i]) ?: continue
        node["name"] = copyNames[i] ?: nodeName(i)
        nodes[i] = node
      }
      return FilamentGlb(withJson(glb, MiniJson.stringify(root)), measured, copies)
    }

    /** Whether there are several top-level nodes, and some can't be told apart by name. */
    private fun hasUnclearRoots(index: GltfSceneIndex): Boolean {
      val roots = index.parents.indices.filter { index.parents[it] < 0 }
      if (roots.size < 2) return false
      val names = roots.map { index.nodeNames[it] }
      return names.any { it.isNullOrEmpty() } || names.toSet().size < names.size
    }

    /** [glb] with its first chunk, which is the JSON, replaced. */
    private fun withJson(glb: ByteBuffer, json: String): ByteBuffer {
      val text = json.toByteArray(Charsets.UTF_8)
      val padded = (text.size + 3) / 4 * 4
      val rest = glb.duplicate().order(ByteOrder.LITTLE_ENDIAN)
      rest.rewind()
      rest.position(HEADER + CHUNK_HEADER + rest.getInt(HEADER))
      val size = HEADER + CHUNK_HEADER + padded + rest.remaining()
      val out = ByteBuffer.allocateDirect(size).order(ByteOrder.LITTLE_ENDIAN)
      out.putInt(glb.duplicate().order(ByteOrder.LITTLE_ENDIAN).getInt(0)).putInt(2).putInt(size)
      out.putInt(padded).putInt(JSON_CHUNK).put(text)
      repeat(padded - text.size) { out.put(' '.code.toByte()) }
      out.put(rest)
      out.rewind()
      return out
    }

    private fun mutableMap(value: Any?): LinkedHashMap<String, Any?>? =
      MiniJson.asMap(value)?.let { LinkedHashMap(it) }

    private const val INSTANCING = "EXT_mesh_gpu_instancing"
    private const val HEADER = 12
    private const val CHUNK_HEADER = 8
    private const val JSON_CHUNK = 0x4E4F534A
  }
}
