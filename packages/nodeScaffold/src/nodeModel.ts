import { onScopeDispose } from "vue";
import { createLocalModelClient } from "@mymypanda/plugin-server/localModelClient";

export * from "@mymypanda/plugin-server/localModelClient";

export function useNodeModel() {
  const lifetime = new AbortController();
  onScopeDispose(() => lifetime.abort());
  return createLocalModelClient(lifetime.signal);
}
