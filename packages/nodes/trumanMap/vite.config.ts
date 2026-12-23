import { createNodeConfig } from "@mymypanda/nodes-scaffold";
import { compressNode } from "./nodeCompression.ts";
import { compactAnimationData } from "./animationDataCompaction.ts";

const config = createNodeConfig({
  name: "trumanMap",
  projectKind: "scene",
  displayName: "Blockout Previs",
  author: "MyMyPanda",
  github: "https://github.com/HBAI-Ltd/Toonflow-app",
}, import.meta.url);

export default { ...config, plugins: [compactAnimationData(), compressNode(), ...config.plugins ?? []] };
