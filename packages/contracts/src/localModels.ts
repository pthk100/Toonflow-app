import type { LocalModelItem } from "@mymypanda/plugin-server/localModels";
export type { LocalModelItem } from "@mymypanda/plugin-server/localModels";

export type LocalModelsStatus = Pick<LocalModelItem, "version" | "fileName" | "sources" | "installed" | "installing"> & {
  directory: string;
  target: string;
  items: LocalModelItem[];
};
