import type { NodeTypesObject } from "@vue-flow/core";
import { shallowReactive, type Component } from "vue";
import * as vueRuntime from "vue";
import * as vueFlowRuntime from "@vue-flow/core";
import * as elementPlusRuntime from "element-plus";
// ACT: 节点拿到的是完整 element-plus 运行时，宿主却只按需加载自己用到的组件样式（如滑块样式只在打开界面设置后才有），
// 节点里的滑块、开关等会不可见；这里随共享运行时加载完整样式。宿主覆盖写在 html:root 下，优先级更高，不受加载顺序影响。
import "element-plus/theme-chalk/index.css";
import * as threeRuntime from "three";
import * as modelIcons from "@mymypanda/model-icons";
import { runAgentLoop } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createTranslator } from "@mymypanda/i18n/vue";

type NodeComponent = Exclude<NodeTypesObject[string], string>;

const components = shallowReactive(new Map<string, NodeComponent>());
const requests = new Map<string, { revision: string; generation: number; result: Promise<NodeComponent> }>();
const revisions = new Map<string, string>();
// 节点 UMD 脚本从这里取宿主共享的运行时；画布与白模预演都经此加载节点。
(window as typeof window & { mymypandaNodeHost?: unknown }).mymypandaNodeHost = {
  vue: vueRuntime, vueFlow: vueFlowRuntime, elementPlus: elementPlusRuntime, three: threeRuntime, modelIcons, ai: { runAgentLoop, createAssistantMessageEventStream },
  i18n: { createTranslator },
};

const generations = new Map<string, number>();
export function unloadNodeComponent(name: string) {
  generations.set(name, (generations.get(name) ?? 0) + 1);
  components.delete(name);
  revisions.delete(name);
  document.getElementById("mymypandaNode-" + name)?.remove();
  const host = window as typeof window & { mymypandaNodes?: NodeTypesObject };
  delete host.mymypandaNodes?.[name];
}

export function getNodeIcon(type?: string): Component | undefined {
  if (!type?.startsWith("remote-")) return;
  return (components.get(type.slice(7)) as { icon?: Component } | undefined)?.icon;
}

export function loadNodeComponent(name: string, url: string, force = false, revision = ""): Promise<NodeComponent> {
  const generation = generations.get(name) ?? 0;
  const pending = requests.get(name);
  if (pending) {
    if (pending.revision === revision && pending.generation === generation) return pending.result;
    return pending.result.catch(() => {}).then(() => {
      if ((generations.get(name) ?? 0) !== generation) throw new Error("节点版本已撤下");
      return loadNodeComponent(name, url, force, revision);
    });
  }
  const nodeWindow = window as typeof window & { mymypandaNodes?: NodeTypesObject };
  const cached = components.get(name) ?? (Object.hasOwn(nodeWindow.mymypandaNodes ?? {}, name) ? nodeWindow.mymypandaNodes?.[name] : undefined);
  if (!force && (!revision || revisions.get(name) === revision) && cached && (typeof cached === "object" || typeof cached === "function")) {
    components.set(name, cached);
    return Promise.resolve(cached);
  }
  components.delete(name);
  // ACT: 同名节点只加载一份脚本，所有画布共享进行中的重载，避免互相清除全局导出。
  const request = (async () => {
    if (revision) {
      if (!/^[0-9a-f]{64}$/.test(revision)) throw new Error("节点版本摘要无效");
      url += "&revision=" + revision;
    }
    const scriptUrl = force ? `${url}${url.includes("?") ? "&" : "?"}reload=${crypto.randomUUID()}` : url;
    const response = await fetch(scriptUrl);
    if (!response.ok) throw new Error(`Failed to load the node script (HTTP ${response.status})`);
    const code = await response.text();
    if (code.includes("mymypandaTiptapHost") || code.includes("toonflowTiptapHost")) await import("@/lib/tiptapHost");
    // ACT: the script text is already fetched; a <script src> to /api cannot carry Authorization
    // (SaaS mode → 401), so it runs from a blob URL. SRI does not apply to blob: URLs, so the
    // revision digest is verified here instead of through script.integrity.
    if (revision) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
      const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
      if (hex !== revision) throw new Error("节点脚本摘要不匹配");
    }
    const blobUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    return new Promise<NodeComponent>((resolve, reject) => {
      if ((generations.get(name) ?? 0) !== generation) return reject(new Error("节点版本已撤下"));
      delete nodeWindow.mymypandaNodes?.[name];
      document.getElementById("mymypandaNode-" + name)?.remove();
      const script = document.createElement("script");
      script.src = blobUrl;
      script.onload = () => {
        script.remove();
        URL.revokeObjectURL(blobUrl);
        const component = nodeWindow.mymypandaNodes?.[name];
        if (!Object.hasOwn(nodeWindow.mymypandaNodes ?? {}, name) || !component || (typeof component !== "object" && typeof component !== "function")) {
          reject(new Error(`The node script does not export the ${name} component`));
          return;
        }
        resolve(component);
      };
      script.onerror = () => {
        script.remove();
        URL.revokeObjectURL(blobUrl);
        delete nodeWindow.mymypandaNodes?.[name];
        reject(new Error("节点脚本加载失败"));
      };
      document.head.append(script);
    });
  })().then(component => {
    if ((generations.get(name) ?? 0) !== generation) {
      throw new Error("节点版本已撤下");
    }
    revisions.set(name, revision);
    components.set(name, component);
    return component;
  }).catch(error => {
    document.getElementById("mymypandaNode-" + name)?.remove();
    delete nodeWindow.mymypandaNodes?.[name];
    throw error;
  }).finally(() => requests.delete(name));
  requests.set(name, { generation, revision, result: request });
  return request;
}
