/**
 * Brand storage migration — carry the operator's saved state across the MyMyPanda rename.
 *
 * Keys moved from `toonflow.*` to `mymypanda.*`. A rename without this loses the project list,
 * the onboarding flag and per-node model choices on the first load after the update, which reads
 * as data loss rather than rebranding.
 *
 * The copy is one-way and non-destructive: the old key is left in place so a downgrade still
 * finds its state. Call `migrateBrandStorage()` once, before any store hydrates.
 */

const RENAMED_KEYS = [
  "developer",
  "projectList",
  "hello",
  "nodeModels",
  "hostWebReady",
] as const;

const PREFIXED = ["automationReadRuns"] as const;

export function migrateBrandStorage(storage: Storage = localStorage): void {
  for (const name of RENAMED_KEYS) {
    const from = `toonflow.${name}`;
    const to = `mymypanda.${name}`;
    try {
      if (storage.getItem(to) !== null) continue;
      const value = storage.getItem(from);
      if (value !== null) storage.setItem(to, value);
    } catch {
      // A blocked or full storage must not stop the app from booting.
    }
  }
  // Automation history is one key per host/directory pair, so match by prefix.
  try {
    const moved: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      for (const name of PREFIXED) {
        if (key?.startsWith(`toonflow.${name}.`)) moved.push(key);
      }
    }
    for (const key of moved) {
      const to = "mymypanda." + key.slice("toonflow.".length);
      if (storage.getItem(to) === null) {
        const value = storage.getItem(key);
        if (value !== null) storage.setItem(to, value);
      }
    }
  } catch {
    // ignore
  }
}
