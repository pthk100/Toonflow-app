/**
 * Client-side half of the canvas document contract: the marker that tells a workspace scan a JSON
 * file is a canvas without parsing the whole file.
 *
 * v2.1 and earlier (and the pre-rebrand fork) wrote `toonflowCanvas`; since the MyMyPanda rebrand the
 * app writes `mymypandaCanvas`. Every reader accepts either key and every writer emits only the new
 * key, so a workspace created by an un-branded 2.1 instance still opens and converges on the new key
 * the next time it is saved. There is no migration pass: workspaces can live in any directory the
 * operator picks (and on cloud storage), so a read-side compatibility check is the only boundary
 * that always applies.
 */
export const canvasMarkerKeys = ["mymypandaCanvas", "toonflowCanvas"] as const;

/** True when a parsed canvas document carries the marker under either key. */
export function isCanvasDocument(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return canvasMarkerKeys.some(key => record[key] === true);
}

/** `{"mymypandaCanvas": true,` or the legacy key — the head of a canvas file, for scans that read bytes only. */
export const canvasMarkerHeader = /^\s*\{\s*"(?:mymypandaCanvas|toonflowCanvas)"\s*:\s*true\s*[,}]/;

/** The marker anywhere in the text that has been read so far. */
export const canvasMarkerToken = /"(?:mymypandaCanvas|toonflowCanvas)"\s*:\s*true\b/;
