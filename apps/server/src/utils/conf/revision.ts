import { createHash } from "node:crypto";

// 单机设置的修订号取保存内容的摘要（与多租户修订号同一取值范围）：哪里改了设置都会变，重启后不变，不另存计数。
export function settingsRevision(settings: Record<string, unknown>) {
  return createHash("sha256").update(JSON.stringify(settings)).digest().readUInt32BE(0) % 2147483647;
}

// 设置修订号响应头。前端 settings store 自 2.1 起按 x-mymypanda-* 读取（readSettings / saveSettings），
// 上游此前只发 X-Toonflow-Settings-Revision，浏览器读不到修订号、从不回传 expectedRevision，
// 保存冲突的 409 分支因此从未生效；旧名字继续发一份给已经在读它的外部脚本。
export const SETTINGS_REVISION_HEADERS = ["X-Mymypanda-Settings-Revision", "X-Toonflow-Settings-Revision"] as const;

export function setSettingsRevision(res: { set(name: string, value: string): unknown }, revision: number | string) {
  for (const header of SETTINGS_REVISION_HEADERS) res.set(header, String(revision));
}
