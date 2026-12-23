<template>
  <!--
    The in-page 3D previs mount for ONE episode scene (no iframe, no canvas page).

    Same trick as the home page's sceneProject.vue: a hidden single-node Vue Flow hosts the
    trumanMap node plugin (loaded from /api/nodes/get like the canvas does), which opens its own
    sceneStudio. The one difference is the `trumanMapInlineHost` provide below: given a target
    element, the node Teleports the studio into OUR viewport container and opens on mount instead
    of showing its button + fullscreen dialog. Same component, same code path — the studio is
    never re-implemented here.
  -->
  <div class="previsStudioHost">
    <div class="previsFlowAnchor" inert aria-hidden="true">
      <vue-flow v-if="nodes" :id="flowId" :nodes="nodes" :nodeTypes="nodeTypes" :nodesDraggable="false" :nodesConnectable="false" :elementsSelectable="false" :deleteKeyCode="null" />
    </div>
    <div ref="editorHost" class="previsEditorHost" />
    <p v-if="errorMessage" class="previsStudioError" role="alert">{{ errorMessage }}</p>
  </div>
</template>

<script setup lang="ts">
import axios from "axios";
import { markRaw, onBeforeUnmount, onMounted, provide, ref, shallowRef } from "vue";
import { VueFlow, useVueFlow, type Node, type NodeTypesObject } from "@vue-flow/core";
import type { NodePersistenceContext } from "@mymypanda/nodes-scaffold/nodeDocument";
import { useNodeToolsContext } from "@mymypanda/nodes-scaffold/nodeTools";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { loadNodeComponent, unloadNodeComponent } from "@/pages/workspace/panels/canvas/loadNodeComponent";

const props = defineProps<{
  /** the workspace project directory (canonical or as given; workspace files resolves it) */
  directory: string;
  /** the trumanMap node id — the folder under assets/ holding this scene's scene.json */
  nodeId: string;
  /** the episode scene id (SC18) — label only */
  sceneId: string;
  /** workspace-relative scene path: assets/<nodeId>/scene.json (what the node's trumanMapPath holds) */
  scenePath: string;
  /**
   * The scene document does not exist yet (the previs page's "New 3D scene + Load episode"): mount
   * the node without trumanMapPath so it creates its own document on the first write.
   */
  newScene?: boolean;
}>();
const emit = defineEmits<{ ready: []; failed: [message: string] }>();

const nodeName = "trumanMap";
const nodeType = `remote-${nodeName}`;
const flowId = `previs-${crypto.randomUUID()}`;
const flow = useVueFlow(flowId);
const getNodeTools = useNodeToolsContext(flow);
const files = useWorkspaceFiles(() => props.directory);
const nodes = shallowRef<Node[]>();
const nodeTypes = shallowRef<NodeTypesObject>({});
const editorHost = ref<HTMLElement | null>(null);
const errorMessage = ref("");
const lifetime = new AbortController();

provide("workspaceFiles", () => files);
provide("workspaceDirectory", () => props.directory);
// The node persists its scene through the workspace files service (assets/<id>/scene.json) and
// calls persistence.save() for the host document; this host has no canvas document to rewrite.
provide("nodePersistence", (): NodePersistenceContext => ({
  directory: props.directory,
  canvasPath: props.scenePath,
  async save() {},
}));
// The inline-host marker the trumanMap node looks for: its target is our viewport container.
provide("trumanMapInlineHost", { target: editorHost });

onBeforeUnmount(() => {
  lifetime.abort();
  unloadNodeComponent(nodeName);
});

onMounted(async () => {
  try {
    const { data } = await axios.get<{ data: { name: string; url: string; enabled?: boolean; revision?: string }[] }>("/api/nodes/get", {
      headers: { "Cache-Control": "no-cache", "x-mymypanda-workspace": "1" },
    });
    const plugin = data.data.find((item) => item.name === nodeName && item.enabled !== false && item.url === `/api/nodes/files?name=${nodeName}`);
    if (!plugin) throw new Error("The trumanMap node plugin is not installed or enabled.");
    const component = await loadNodeComponent(nodeName, plugin.url, false, plugin.revision);
    lifetime.signal.throwIfAborted();
    nodeTypes.value = { [nodeType]: markRaw(component) };
    // The node reads its scene from data.trumanMapPath; the node id must be the assets/ folder name
    // (the node writes/reads assets/<id>/scene.json and refuses any other path).
    nodes.value = [
      {
        id: props.nodeId,
        type: nodeType,
        position: { x: 0, y: 0 },
        data: props.newScene
          ? { label: `Blockout Previs · ${props.sceneId}` }
          : { label: `Blockout Previs · ${props.sceneId}`, trumanMapPath: props.scenePath },
      },
    ];
    // The node registers its nodeTools in its setup (Vue Flow mounts the node on the next tick);
    // the page drives the studio through them (editorState / editorSelect / editorPlayback).
    const tools = getNodeTools();
    for (let tries = 0; tries < 400; tries++) {
      lifetime.signal.throwIfAborted();
      if (tools.list([props.nodeId], ["node:editorState"]).next().value) {
        emit("ready");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("The trumanMap studio did not register its editor tools in time.");
  } catch (error) {
    if (lifetime.signal.aborted) return;
    const message = error instanceof Error ? error.message : "The 3D previs studio failed to load.";
    errorMessage.value = message;
    emit("failed", message);
  }
});

/** Call one of the trumanMap node's own tools (node:editorState / node:editorSelect / …). */
function callTool(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) {
  return getNodeTools().call({ nodeId: props.nodeId, name: `node:${name}`, args }, signal);
}

defineExpose({ callTool });
</script>

<style lang="scss" scoped>
.previsStudioHost {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
}
.previsFlowAnchor {
  position: fixed;
  top: 0;
  left: 0;
  width: 320px;
  height: 240px;
  overflow: hidden;
  visibility: hidden;
  opacity: 0;
  pointer-events: none;
  z-index: -1;
}
.previsEditorHost {
  width: 100%;
  height: 100%;
  min-height: 0;
}
.previsStudioError {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  margin: 0;
  padding: 16px;
  color: var(--el-color-danger);
  font-size: 12px;
  text-align: center;
}
</style>
