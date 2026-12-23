import type { LocalModelItem } from "@mymypanda/plugin-server/localModels";
import type { LocalModelRunRequest, LocalModelRunResult } from "@mymypanda/plugin-server/localModelInference";
export * from "@mymypanda/contracts/localModels";

export type ModelRunner = (request: LocalModelRunRequest, signal?: AbortSignal) => Promise<LocalModelRunResult>;
export type ResolveModelRunner = (model: Readonly<Pick<LocalModelItem, "id" | "version" | "fileName"> & { sha256: string }>) => ModelRunner | undefined;
