// FORK-ONLY (WP4 / decision D1): the six trumanMap exporters upstream 2.1.0 retired are kept here and hooked into
// 2.1's exportBundle registry + sceneStudio runExport with minimal edits, so future upstream trumanMap merges stay cheap.
// Tier 1 (pure-function docs): shotList (printable HTML + CSV + floor-plan SVG, per-shot still), edl, script.
// Tier 2 (render-dependent): views (four views per shot, 2x2), overview (scene miniature), previs (whole film 24 fps
// with shot no. / timecode / dialogue subtitles / slate).
import { markMessages, t, translate } from "@mymypanda/i18n/vue";
import { cameraCoveragePrefix, stripNamePrefix } from "./dataNameI18n";
import { describeCameraAngle, filmAspect, getCameraFov, getCameraShotAt, getFilmFrameHeight, getFilmSize, type CameraFraming, type CameraShot, type SceneCamera } from "./cameraDocument";
import type { SceneDocument, Vector3Value } from "./sceneDocument";
import type { SceneViewport } from "./sceneViewport";
import { previsFps, type ProgramPlan, type ProgramTimeline } from "./exportRender";
import { describeShotSize, lineOverrun, type ShotListRow } from "./shotList";
import { createPrevisRecorder, type PrevisRecorder, type PrevisVideo } from "./previsVideo";
import { encodeCanvas } from "./exportBundle";
import { getAssetItemType } from "./assetMetadata";
import { findAxisCrossings, getRouteAxes } from "./shotCoverage";
import { getPerformanceTracks } from "./performanceDocument";
import { stagePoseAt } from "./stageShots";
import { measureAssetFootprint } from "./setDressing";
import type { WeatherLayerKey } from "./weatherModel";

// ACT: 勾选式导出里 2.1 退休的六样：每镜四视图；整场微缩图、分镜脚本、预演小样、镜头表、剪辑表。
export const retiredExportItemKeys = ["overview", "views", "script", "previs", "shotList", "edl"] as const;
export type RetiredExportItem = (typeof retiredExportItemKeys)[number];
export const retiredExportItemInfo: Record<RetiredExportItem, { name: string; perShot: boolean; title: string }> = markMessages({
  views: { name: "四视图", perShot: true, title: "每镜一张场景四视图：以这一镜的主体为中心，从机位一侧、右、后、左四个方向斜俯拍，拼成2×2" },
  overview: { name: "场景微缩图", perShot: false, title: "整个场景的鸟瞰全貌，从第一镜的机位一侧斜俯拍" },
  script: { name: "分镜脚本", perShot: false, title: "逐镜景别、角度、焦段、时间、画面描述和台词" },
  previs: { name: "预演小样", perShot: false, title: "整片按成片切换，带镜号、时间码和台词字幕" },
  shotList: { name: "镜头表", perShot: false, title: "逐镜截图、景别、入画人物、台词，带机位平面图；可打印、存PDF、下CSV" },
  edl: { name: "剪辑表 EDL", perShot: false, title: "剪辑软件导入后把预演小样按镜头切开" },
});
// 和 fork 一样：微缩图、四视图默认勾上；分镜脚本、预演小样、镜头表、剪辑表默认不勾。
export const retiredDefaultExportPicks: Record<RetiredExportItem, boolean> = { views: true, overview: true, script: false, previs: false, shotList: false, edl: false };

// ---------------------------------------------------------------------------------------------------------------
// Tier 1: documents (pure functions, ported from the fork's shotList.ts)
// ---------------------------------------------------------------------------------------------------------------

export type EdlEvent = { start: number; end: number; label: string; note?: string };
export type InventoryRow = { name: string; kind: string; count: number };
/** 平面图里的一件东西：俯视矩形（米、转角度数）或人物点。 */
export type PlanItem = { kind: "set" | "person" | "lead"; name: string; x: number; z: number; width: number; depth: number; rotation: number };
export type PlanCamera = { number: string; name: string; x: number; z: number; tx: number; tz: number; focalLength: number; path?: { x: number; z: number }[] };
export type PlanRoute = { points: { x: number; z: number }[]; lead: boolean };
/** 镜头表的一行：2.1 的 ShotListRow 加上 fork 当时带的截图和越轴标记。 */
export type RetiredShotRow = ShotListRow & { image?: string; crossesAxis?: boolean };

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, "0")}`;
const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
const castText = (cast?: ShotListRow["cast"]) => !cast ? "" : [cast.names.join("、"), cast.extras ? `群演${cast.extras}人` : ""].filter(Boolean).join("；");

export function describeMovement(camera: SceneCamera, shot?: CameraShot) {
  const parts: string[] = [];
  const track = shot?.track ?? camera.track;
  if (shot?.path) parts.push("移动/推拉");
  if (track) parts.push(track.mode === "follow" ? "跟拍" : "摇镜跟踪");
  if (shot?.keys?.some(key => Math.abs(key.focal - shot.frame.focalLength) > 0.5)) parts.push("变焦");
  if (shot?.keys?.some(key => key.pan || key.tilt) || shot?.aimEnd) parts.push("摇");
  if (shot?.keys?.some(key => key.roll)) parts.push("斜角");
  if (shot?.shake) parts.push("手持");
  return parts.length ? parts.join(" + ") : "固定";
}

/** ACT: 画面描述（可直接当AI出图、出视频的提示词）：场景，景别（焦段），运镜，画面里的人，台词或说明。 */
export function describeShotPrompt(row: RetiredShotRow, scene = "") {
  const cast = castText(row.cast);
  return [scene, `${describeShotSize(row.camera, row.focalLength)}（${Math.round(row.focalLength)}mm）`, row.angle ?? "", describeMovement(row.camera, row.shot), cast ? `画面里：${cast}` : "", row.shot?.note ?? ""].filter(Boolean).join("，");
}

/**
 * ACT: 剪辑表（CMX3600 EDL）：每个成片镜头一条剪辑事件，源素材就是导出的预演小样（clip 名对上文件名，剪辑软件按名字关联），
 * 源时间码=成片时间（预演小样从00:00:00:00开始），记录时间码从01:00:00:00起；镜号景别机位写成标记（LOC），台词写进注释。
 */
export function createEdl(title: string, clip: string, events: readonly EdlEvent[], fps = previsFps) {
  const tc = (seconds: number, hours = 0) => {
    const frames = Math.round(seconds * fps) + hours * 3600 * fps;
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${pad(Math.floor(frames / fps / 3600))}:${pad(Math.floor(frames / fps / 60) % 60)}:${pad(Math.floor(frames / fps) % 60)}:${pad(frames % fps)}`;
  };
  const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
  const lines = [`TITLE: ${oneLine(title).slice(0, 70) || "PREVIS"}`, "FCM: NON-DROP FRAME", ""];
  events.filter(event => event.end > event.start).forEach((event, index) => {
    lines.push(`${String(index + 1).padStart(3, "0")}  AX       V     C        ${tc(event.start)} ${tc(event.end)} ${tc(event.start, 1)} ${tc(event.end, 1)}`);
    lines.push(`* FROM CLIP NAME: ${clip}`);
    lines.push(`* LOC: ${tc(event.start, 1)} YELLOW  ${oneLine(event.label)}`);
    if (event.note) lines.push(`* COMMENT: ${oneLine(event.note)}`);
    lines.push("");
  });
  return lines.join("\r\n");
}

/** 镜头表CSV（UTF-8带BOM，Excel直接打开不乱码）：镜号、机位、景别、焦段、运动、主体、开始、结束、时长、备注。 */
export function createShotListCsv(rows: RetiredShotRow[], scene = "") {
  const cell = (value: string | number) => { const text = String(value); return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text; };
  const header = ["镜号", "机位", "景别", "角度", "焦段mm", "机位高m", "距主体m", "运动", "主体", "入画人物", "开始秒", "结束秒", "时长秒", "备注", "越轴", "画面描述", "提示"];
  const body = rows.map(row => [row.index, row.camera.name, describeShotSize(row.camera, row.focalLength), row.angle ?? "", Math.round(row.focalLength), row.cameraHeight?.toFixed(1) ?? "", row.subjectDistance?.toFixed(1) ?? "", describeMovement(row.camera, row.shot), row.subject ?? "", castText(row.cast), row.start.toFixed(2), row.end.toFixed(2), (row.end - row.start).toFixed(2), row.shot?.note ?? "", row.crossesAxis ? "越轴" : "", describeShotPrompt(row, scene), (overrun => overrun ? `台词约需${overrun.toFixed(1)}秒，可能说不完` : "")(lineOverrun(row))].map(cell).join(","));
  return "\ufeff" + [header.join(","), ...body].join("\r\n");
}

export function createShotListHtml(title: string, rows: RetiredShotRow[], note: string, inventory: InventoryRow[] = [], floorPlan = "", scene = "") {
  const total = rows.at(-1)?.end ?? 0;
  const csv = "data:text/csv;charset=utf-8," + encodeURIComponent(createShotListCsv(rows, scene));
  const castOf = (row: RetiredShotRow) => escape((row.cast?.names ?? []).join("|"));
  const castNames = [...new Set(rows.flatMap(row => row.cast?.names ?? []))];
  const body = rows.map(row => `<tr data-cast="${castOf(row)}">
<td class="no">${row.index}</td>
<td class="frame">${row.image ? `<img src="${row.image}" alt="镜头${row.index}画面">` : "<div class=\"empty\">无画面</div>"}</td>
<td><strong>${escape(row.camera.name)}</strong><span>${escape(describeShotSize(row.camera, row.focalLength))}${row.angle ? " · " + escape(row.angle) : ""} · ${Math.round(row.focalLength)}mm</span>${row.cameraHeight !== undefined ? `<span>机位高 ${row.cameraHeight.toFixed(1)} 米${row.subjectDistance !== undefined ? ` · 距主体 ${row.subjectDistance.toFixed(1)} 米` : ""}</span>` : ""}<span>${escape(describeMovement(row.camera, row.shot))}</span>${row.subject ? `<span>主体：${escape(row.subject)}</span>` : ""}${row.cast && (row.cast.names.length || row.cast.extras) ? `<span>入画：${escape(castText(row.cast))}</span>` : ""}</td>
<td class="time">${clock(row.start)} – ${clock(row.end)}<span>${(row.end - row.start).toFixed(1)} 秒</span></td>
<td class="notes">${row.crossesAxis ? `<span style="color:#c0392b;font-weight:600">⚠ 越轴：和上一镜的机位在对话双方连线两侧</span>` : ""}${(overrun => overrun ? `<span style="color:#b7791f;font-weight:600">⚠ 台词约需 ${overrun.toFixed(1)} 秒，镜头只有 ${(row.end - row.start).toFixed(1)} 秒，可能说不完</span>` : "")(lineOverrun(row))}${row.shot?.note ? escape(row.shot.note) : ""}</td>
</tr>`).join("\n");
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
<style>
:root { color-scheme: light; --line: #d9dde3; --muted: #6b7380; }
a { color: #2f6fde; } @media print { a { display: none; } }
body { margin: 24px; font: 13px/1.5 system-ui, "PingFang SC", "Microsoft YaHei", sans-serif; color: #1f2329; background: #fff; }
h1 { margin: 0 0 4px; font-size: 20px; } p.meta { margin: 0 0 16px; color: var(--muted); }
table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid var(--line); padding: 8px; vertical-align: top; text-align: left; }
th { background: #f4f6f8; font-weight: 600; } td span { display: block; color: var(--muted); font-size: 12px; }
td.no { width: 40px; text-align: center; font-weight: 600; font-size: 16px; } td.frame { width: 320px; } td.frame img { display: block; max-width: 320px; max-height: 240px; border-radius: 4px; }
td.time { width: 120px; font-variant-numeric: tabular-nums; } td.notes { min-width: 140px; } .empty { width: 320px; aspect-ratio: 16 / 9; display: grid; place-items: center; background: #eef0f3; color: var(--muted); }
h2 { margin: 28px 0 4px; font-size: 16px; } table.inventory { width: auto; min-width: 420px; } td.count { text-align: right; font-variant-numeric: tabular-nums; }
tr { break-inside: avoid; } @media print { body { margin: 10mm; } th { background: #eee; } }
nav.views { margin: 0 0 12px; font-size: 13px; } p.castFilter { margin: 0 0 8px; font-size: 13px; } @media print { p.castFilter { display: none; } } nav.views a { margin-right: 12px; }
.board { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
.panel { break-inside: avoid; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
.panel img, .panel .empty { display: block; width: 100%; max-height: 360px; object-fit: contain; background: #111; border-radius: 0; }
.panel .cap { padding: 6px 8px; } .panel .cap b { font-size: 14px; } .panel .cap span { display: block; color: var(--muted); font-size: 12px; } .panel .cap p { margin: 4px 0 0; }
.panel.axis { outline: 2px solid #c0392b; }
@media print { h2.boardTitle { break-before: page; } }
</style></head><body>
<h1>${escape(title)}</h1>
<p class="meta">${rows.length} 个镜头 · 总长 ${clock(total)} · ${escape(note)} · <a href="${csv}" download="${escape(title)}.csv">下载CSV（排期表用）</a></p>
${castNames.length > 1 ? `<p class="castFilter">只看 <select onchange="document.querySelectorAll('[data-cast]').forEach(el => { el.style.display = !this.value || el.dataset.cast.split('|').includes(this.value) ? '' : 'none'; })"><option value="">全部镜头</option>${castNames.map(name => `<option value="${escape(name)}">${escape(name)}</option>`).join("")}</select> 出现的镜头</p>` : ""}
<nav class="views"><a href="#list">镜头表</a><a href="#board">分镜板</a>${floorPlan ? '<a href="#plan">机位平面图</a>' : ""}</nav>
<a id="list"></a>
<table><thead><tr><th>镜号</th><th>画面</th><th>机位 / 景别 / 运动</th><th>时间</th><th>备注</th></tr></thead><tbody>
${body}
</tbody></table>
<h2 class="boardTitle" id="board">分镜板</h2>
<div class="board">
${rows.map(row => `<div class="panel${row.crossesAxis ? " axis" : ""}" data-cast="${castOf(row)}">${row.image ? `<img src="${row.image}" alt="镜头${row.index}画面">` : '<div class="empty">无画面</div>'}<div class="cap"><b>${row.index}</b> · ${escape(describeShotSize(row.camera, row.focalLength))}${row.angle && row.angle !== "平视" ? " · " + escape(row.angle) : ""} · ${Math.round(row.focalLength)}mm<span>${clock(row.start)} – ${clock(row.end)} · ${escape(describeMovement(row.camera, row.shot))}${row.crossesAxis ? " · ⚠越轴" : ""}${lineOverrun(row) ? " · ⚠台词说不完" : ""}</span>${row.shot?.note ? `<p>${escape(row.shot.note)}</p>` : ""}</div></div>`).join("\n")}
</div>
${floorPlan ? `<h2 id="plan">机位平面图</h2>${floorPlan}` : ""}
${(() => {
  // 主演出镜统计：按入画人物汇总每位主演出现在哪几镜、合计多少秒，排演员档期用。
  const stats = new Map<string, { shots: number[]; seconds: number }>();
  for (const row of rows) for (const name of row.cast?.names ?? []) { const entry = stats.get(name) ?? { shots: [], seconds: 0 }; entry.shots.push(row.index); entry.seconds += row.end - row.start; stats.set(name, entry); }
  if (!stats.size) return "";
  return `<h2>主演出镜</h2><table class="inventory"><thead><tr><th>主演</th><th>镜号</th><th>合计</th></tr></thead><tbody>
${[...stats].sort((a, b) => b[1].seconds - a[1].seconds).map(([name, entry]) => `<tr><td>${escape(name)}</td><td>${entry.shots.join("、")}</td><td class="count">${entry.seconds.toFixed(1)} 秒</td></tr>`).join("\n")}
</tbody></table>`;
})()}
${inventory.length ? `<h2>置景与人物清单</h2><p class="meta">共 ${inventory.reduce((sum, row) => sum + row.count, 0)} 件，${inventory.length} 种</p>
<table class="inventory"><thead><tr><th>名称</th><th>类别</th><th>数量</th></tr></thead><tbody>
${inventory.map(row => `<tr><td>${escape(row.name)}</td><td>${escape(row.kind)}</td><td class="count">${row.count}</td></tr>`).join("\n")}
</tbody></table>` : ""}
</body></html>`;
}

/**
 * ACT: 机位平面图（俯视，SVG）：陈设占地灰块、群演小点、主演红点和名字、走位路线、机位三角和视野扇形，旁边标它负责的镜号。
 * 视图按所有内容的包围盒取景，正上方为-Z（场景北），给摄影、灯光、美术对位用。
 */
export function createFloorPlanSvg(items: PlanItem[], cameras: PlanCamera[], routes: PlanRoute[]) {
  const xs = [...items.flatMap(item => [item.x - item.width / 2, item.x + item.width / 2]), ...cameras.flatMap(camera => [camera.x, camera.tx]), ...routes.flatMap(route => route.points.map(point => point.x))];
  const zs = [...items.flatMap(item => [item.z - item.depth / 2, item.z + item.depth / 2]), ...cameras.flatMap(camera => [camera.z, camera.tz]), ...routes.flatMap(route => route.points.map(point => point.z))];
  if (!xs.length) return "";
  const pad = 3, minX = Math.min(...xs) - pad, maxX = Math.max(...xs) + pad, minZ = Math.min(...zs) - pad, maxZ = Math.max(...zs) + pad;
  const width = 900, scale = width / Math.max(1, maxX - minX), height = Math.round((maxZ - minZ) * scale);
  const px = (x: number) => ((x - minX) * scale).toFixed(1), pz = (z: number) => ((z - minZ) * scale).toFixed(1);
  const sets = items.filter(item => item.kind === "set").map(item => `<rect x="${px(item.x - item.width / 2)}" y="${pz(item.z - item.depth / 2)}" width="${(item.width * scale).toFixed(1)}" height="${(item.depth * scale).toFixed(1)}" transform="rotate(${-item.rotation} ${px(item.x)} ${pz(item.z)})" fill="#d5d9df" stroke="#9aa3ad" stroke-width="1"><title>${escape(item.name)}</title></rect>`).join("");
  const lines = routes.map(route => `<polyline points="${route.points.map(point => `${px(point.x)},${pz(point.z)}`).join(" ")}" fill="none" stroke="${route.lead ? "#d0473b" : "#7aa7d6"}" stroke-width="${route.lead ? 2 : 1}" stroke-dasharray="${route.lead ? "" : "4 3"}" opacity="0.8"/>`).join("");
  const people = items.filter(item => item.kind !== "set").map(item => item.kind === "lead"
    ? `<circle cx="${px(item.x)}" cy="${pz(item.z)}" r="5" fill="#d0473b"/><text x="${(Number(px(item.x)) + 7).toFixed(1)}" y="${(Number(pz(item.z)) + 4).toFixed(1)}" font-size="12" fill="#a1342a">${escape(item.name)}</text>`
    : `<circle cx="${px(item.x)}" cy="${pz(item.z)}" r="2.5" fill="#6b7380"/>`).join("");
  const cams = cameras.map(camera => {
    const angle = Math.atan2(camera.tx - camera.x, camera.tz - camera.z), half = Math.atan(getFilmFrameHeight() * filmAspect / 2 / camera.focalLength), reach = Math.min(Math.hypot(camera.tx - camera.x, camera.tz - camera.z), 12) * scale;
    const cx = Number(px(camera.x)), cz = Number(pz(camera.z));
    const edge = (a: number) => `${(cx + Math.sin(a) * reach).toFixed(1)},${(cz + Math.cos(a) * reach).toFixed(1)}`;
    const path = camera.path?.length ? `<polyline points="${camera.path.map(point => `${px(point.x)},${pz(point.z)}`).join(" ")}" fill="none" stroke="#2f6fde" stroke-width="1.5" marker-end="url(#arrow)"/>` : "";
    return `${path}<polygon points="${cx},${cz} ${edge(angle - half)} ${edge(angle + half)}" fill="#2f6fde" opacity="0.12"/><circle cx="${cx}" cy="${cz}" r="6" fill="#2f6fde"/><text x="${cx + 8}" y="${cz - 8}" font-size="12" font-weight="600" fill="#1f4fa8">${escape(camera.name)} · ${escape(camera.number)}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" style="max-width:${width}px;border:1px solid #d9dde3;border-radius:6px;background:#fafbfc"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#2f6fde"/></marker></defs>${sets}${lines}${people}${cams}<text x="8" y="16" font-size="11" fill="#6b7380">俯视 · 上方为北(-Z) · 比例 1格≈${(50 / scale).toFixed(1)}米</text></svg>`;
}

/** 分镜脚本：逐镜的景别、角度、焦段、时间、画面描述（提示词）和台词，建成文本节点可连到出图、出视频节点。 */
export function storyboardScript(rows: RetiredShotRow[], sceneLabel: string, filmFormatValue: string) {
  return [`# 分镜脚本（${sceneLabel} · 画幅${filmFormatValue} · ${rows.length} 个镜头）`, ...rows.map(row => [
    `## 第${row.index}镜 · ${describeShotSize(row.camera, row.focalLength)} · ${row.angle ?? "平视"} · ${Math.round(row.focalLength)}mm · ${clock(row.start)}–${clock(row.end)}${row.cameraHeight !== undefined ? ` · 机位高${row.cameraHeight.toFixed(1)}米` : ""}${row.subjectDistance !== undefined ? ` · 距主体${row.subjectDistance.toFixed(1)}米` : ""}`,
    `画面：${describeShotPrompt({ ...row, shot: row.shot && { ...row.shot, note: undefined } }, sceneLabel)}`,
    ...(row.shot?.note ? [`台词/动作：${row.shot.note}`] : []),
  ].join("\n"))].join("\n\n");
}

/** 镜头标签：“第N镜 · 景别·角度 · 台词”，图片节点名、分镜总览格子下的字用。 */
export function shotLabel(row: RetiredShotRow) {
  return [`第${row.index}镜`, describeShotSize(row.camera, row.focalLength) + (row.angle && row.angle !== "平视" ? "·" + row.angle : ""), row.shot?.note].filter(Boolean).join(" · ").slice(0, 80);
}

/** 场景信息（场记、通告、画面描述用）：日/夜按世界时间，内/外按场景里有没有围起来的墙或整块内景，天气按当前天气层。 */
export function sceneInfo(scene: SceneDocument, fallbackHour: number) {
  const hour = scene.time?.hour ?? fallbackHour;
  const daypart = hour < 5 || hour >= 19.5 ? "夜" : hour < 7 ? "晨" : hour >= 17.5 ? "昏" : "日";
  const interior = scene.objects.filter(object => object.visible && object.asset.id.startsWith("brushWall")).length >= 3 || scene.objects.some(object => object.visible && /内景|布景·|轿厢/.test(object.asset.name)) ? "内" : "外";
  const layers = (scene.weather?.layers ?? {}) as Partial<Record<WeatherLayerKey, number>>;
  const weatherName = (layers.rain ?? 0) > 0.2 ? "雨" : (layers.snow ?? 0) > 0.2 ? "雪" : (layers.fog ?? 0) > 0.3 ? "雾" : (layers.clouds ?? 0) > 0.5 ? "阴" : "晴";
  const label = [...(scene.objectGroups ?? []).map(group => group.name).slice(0, 2), `${daypart}·${interior === "内" ? "内景" : "外景"}·${weatherName}`].join("，");
  return { daypart, interior, weatherName, label };
}

/** ACT: 镜头表：逐镜截图（rows里已经带好640宽小图）、景别、入画人物、台词，越轴标记，置景与人物清单，机位平面图，生成自包含HTML。 */
export function createShotListFile(input: { scene: SceneDocument; rows: RetiredShotRow[]; cameras: SceneCamera[]; date: Date; stamp: string; sceneName: string; filmFormat: string; info: ReturnType<typeof sceneInfo> }): File {
  const { scene, rows, cameras, date, stamp } = input;
  // 越轴：和时间轴成片行同一套判断。
  const crossings = new Set(findAxisCrossings(scene.objects, cameras, rows.map(row => ({ number: row.index, cameraId: row.camera.id, start: row.start, end: row.end })), getRouteAxes(scene), (id, time) => stagePoseAt(scene, id, time)?.at));
  for (const row of rows) if (crossings.has(row.index)) row.crossesAxis = true;
  // 置景与人物清单：按素材汇总；群演（胶囊人）、演员（骨骼人物）、墙体和铺装单独归类，给美术、制片备景备人。
  const inventory = new Map<string, InventoryRow>();
  for (const object of scene.objects.filter(object => object.visible)) {
    const asset = object.asset;
    const kind = asset.shape === "person" || asset.shape === "seatedPerson" || asset.shape === "kneelingPerson" ? "群演" : asset.shape === "riggedPerson" ? "演员" : asset.id.startsWith("brushWall") ? "墙体" : asset.id.startsWith("brushPaving") ? "地面铺装" : getAssetItemType(asset) ?? asset.category ?? "其他";
    const name = asset.shape === "person" ? "群演（胶囊人）" : asset.shape === "seatedPerson" ? "群演（坐席）" : asset.shape === "kneelingPerson" ? "群演（跪坐）" : asset.shape === "riggedPerson" ? object.name : asset.name;
    const key = kind + "|" + name;
    const row = inventory.get(key) ?? { name, kind, count: 0 };
    row.count++;
    inventory.set(key, row);
  }
  const order = ["演员", "群演"];
  const items = [...inventory.values()].sort((a, b) => (order.indexOf(b.kind) - order.indexOf(a.kind)) || a.kind.localeCompare(b.kind, "zh") || b.count - a.count);
  const { daypart, interior, weatherName, label: sceneLabel } = input.info;
  // 机位平面图：陈设按实测占地画灰块（地面铺装不画），主演（骨骼人物、被跟拍的人）红点，走位路线，机位和它负责的镜号。
  const leadIds = new Set([...scene.objects.filter(object => object.asset.shape === "riggedPerson").map(object => object.id), ...cameras.flatMap(camera => [camera.track?.objectId, ...(camera.shots ?? []).map(shot => shot.track?.objectId)]).filter((id): id is string => !!id)]);
  const planItems: PlanItem[] = scene.objects.filter(object => object.visible && !object.asset.id.startsWith("brushPaving")).flatMap<PlanItem>(object => {
    if (/person/i.test(object.asset.shape ?? "")) return [{ kind: leadIds.has(object.id) ? "lead" as const : "person" as const, name: object.name, x: object.position.x, z: object.position.z, width: 0.5, depth: 0.5, rotation: 0 }];
    const footprint = measureAssetFootprint(object.asset);
    return footprint ? [{ kind: "set" as const, name: object.name, x: object.position.x, z: object.position.z, width: footprint.width * object.scale.x, depth: footprint.depth * object.scale.z, rotation: object.rotation.y }] : [];
  });
  const planCameras: PlanCamera[] = cameras.flatMap(camera => {
    const numbers = rows.filter(row => row.camera.id === camera.id).map(row => row.index);
    if (!numbers.length) return [];
    const shot = rows.find(row => row.camera.id === camera.id)?.shot;
    const frame = shot?.frame ?? camera.frame;
    return [{ number: `第${numbers.join("、")}镜`, name: stripNamePrefix(camera.name, cameraCoveragePrefix), x: frame.position.x, z: frame.position.z, tx: frame.target.x, tz: frame.target.z, focalLength: frame.focalLength, ...(shot?.path ? { path: shot.path.map(point => ({ x: point.x, z: point.z })) } : {}) }];
  });
  const planRoutes: PlanRoute[] = getPerformanceTracks(scene.life, scene.objects, scene.objectGroups).flatMap(track => {
    const object = scene.objects.find(item => item.id === track.objectId);
    return object ? [{ lead: leadIds.has(object.id), points: [{ x: object.position.x, z: object.position.z }, ...track.points.map(point => ({ x: point[0]!, z: point[2]! }))] }] : [];
  });
  const html = createShotListHtml("预演镜头表", rows, `${daypart} · ${interior} · ${weatherName} · 画幅${input.filmFormat} · ${scene.objects.length} 件陈设与人物 · 导出于 ${date.toLocaleString()}`, items, createFloorPlanSvg(planItems, planCameras, planRoutes), sceneLabel);
  return new File([html], `镜头表${input.sceneName}-${stamp}.html`, { type: "text/html" });
}

/** ACT: 剪辑表（EDL）：成片每个镜头一条剪辑事件，源素材是预演小样，镜号景别机位写成标记、台词写进注释。 */
export function createEdlFile(input: { plan: ProgramPlan; stamp: string; clip: string; sceneName: string; label: string }): File {
  const { cameras, segments } = input.plan;
  const events = segments.map((segment, index) => {
    const camera = cameras.find(item => item.id === segment.cameraId)!;
    const shot = getCameraShotAt(camera, (segment.start + segment.end) / 2);
    const focal = shot?.frame?.focalLength ?? camera.frame.focalLength;
    return { start: segment.start, end: segment.end, label: `第${index + 1}镜 ${describeShotSize(camera, focal)} ${Math.round(focal)}mm ${stripNamePrefix(camera.name, cameraCoveragePrefix)}`, note: shot?.note };
  });
  return new File([createEdl(input.label, input.clip, events, previsFps)], `剪辑表${input.sceneName}-${input.stamp}.edl`, { type: "text/plain" });
}

// ---------------------------------------------------------------------------------------------------------------
// Tier 2: render-dependent (viewport capture: overview, four views, previs)
// ---------------------------------------------------------------------------------------------------------------

/** 把几张同样大小的图拼成网格（四视图2×2），每格左上角压一个小标签。 */
export async function composeImageGrid(images: { blob: Blob; label: string }[], columns: number): Promise<Blob> {
  const bitmaps = await Promise.all(images.map(image => createImageBitmap(image.blob)));
  try {
    const cell = { width: bitmaps[0]!.width, height: bitmaps[0]!.height }, gap = Math.max(4, Math.round(cell.width / 160));
    const rows = Math.ceil(bitmaps.length / columns);
    const canvas = Object.assign(document.createElement("canvas"), { width: columns * cell.width + (columns - 1) * gap, height: rows * cell.height + (rows - 1) * gap });
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#111"; context.fillRect(0, 0, canvas.width, canvas.height);
    const unit = Math.min(cell.width, cell.height) / 540;
    context.font = `600 ${Math.round(22 * unit)}px system-ui, "Microsoft YaHei", sans-serif`;
    context.textBaseline = "middle";
    for (const [index, bitmap] of bitmaps.entries()) {
      const x = (index % columns) * (cell.width + gap), y = Math.floor(index / columns) * (cell.height + gap);
      context.drawImage(bitmap, x, y, cell.width, cell.height);
      const label = images[index]!.label, pad = 10 * unit, height = 34 * unit, width = context.measureText(label).width + pad * 2;
      context.fillStyle = "rgba(0,0,0,0.55)"; context.beginPath(); context.roundRect(x + 12 * unit, y + 12 * unit, width, height, height / 2); context.fill();
      context.fillStyle = "#fff"; context.fillText(label, x + 12 * unit + pad, y + 12 * unit + height / 2);
    }
    return encodeCanvas(canvas, "image/jpeg", 0.88);
  } finally { for (const bitmap of bitmaps) bitmap.close(); }
}

const isPersonShape = (shape?: string) => /person/i.test(shape ?? "");

/**
 * ACT: 场景微缩图：整个场景的鸟瞰全貌（人物在第一镜时的位置），从第一镜机位那一侧斜俯拍38°、35mm，按全部陈设、人物和机位的范围取景。
 * 大场景（城市、整片地图）超过150米时只框镜头拍到的这一片：人物、机位和注视点外扩15米，以及压在这片里的陈设。
 */
export async function captureOverview(viewport: SceneViewport, scene: SceneDocument, plan: ProgramPlan, width: number) {
  const first = plan.segments[0]!;
  const middle = (first.start + first.end) / 2;
  viewport.seekPerformance(plan.range.start + middle, "start");
  viewport.seekPerformance(plan.range.start + middle, "end");
  await viewport.whenReady();
  const camera = plan.cameras.find(item => item.id === first.cameraId);
  const pose = camera && (viewport.getCameraPose(camera.id) ?? getCameraShotAt(camera, middle)?.frame ?? camera.frame);
  const action: Vector3Value[] = [];
  for (const object of scene.objects) if (object.visible && isPersonShape(object.asset.shape)) action.push(viewport.getSubjectPosition({ objectId: object.id, mode: "aim" }) ?? object.position);
  for (const item of plan.cameras) for (const frame of [item.frame, ...(item.shots ?? []).map(shot => shot.frame)]) if (frame) action.push(frame.position, frame.target);
  type Box = { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
  const boxes: Box[] = scene.objects.filter(object => object.visible && !isPersonShape(object.asset.shape) && !object.asset.id.startsWith("brushPaving")).flatMap(object => {
    const { center, size } = viewport.getBounds(object.id);
    // 天空罩、整片地貌这类超大物件不算进取景范围。
    if (!(size.x < 400 && size.z < 400)) return [];
    return [{ minX: center.x - size.x / 2, maxX: center.x + size.x / 2, minY: center.y - size.y / 2, maxY: center.y + size.y / 2, minZ: center.z - size.z / 2, maxZ: center.z + size.z / 2 }];
  });
  const pointBox = (point: Vector3Value): Box => ({ minX: point.x, maxX: point.x, minY: point.y, maxY: point.y, minZ: point.z, maxZ: point.z });
  const union = (items: Box[]) => items.reduce<Box | undefined>((all, item) => all ? { minX: Math.min(all.minX, item.minX), maxX: Math.max(all.maxX, item.maxX), minY: Math.min(all.minY, item.minY), maxY: Math.max(all.maxY, item.maxY), minZ: Math.min(all.minZ, item.minZ), maxZ: Math.max(all.maxZ, item.maxZ) } : { ...item }, undefined);
  const people = action.map(pointBox);
  let bounds = union([...boxes, ...people]);
  if (!bounds) return undefined;
  if (Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) > 150) {
    const area = union(people)!;
    const margin = 15;
    const near = boxes.filter(box => box.maxX > area.minX - margin && box.minX < area.maxX + margin && box.maxZ > area.minZ - margin && box.minZ < area.maxZ + margin)
      .map(box => ({ ...box, minX: Math.max(box.minX, area.minX - margin), maxX: Math.min(box.maxX, area.maxX + margin), minZ: Math.max(box.minZ, area.minZ - margin), maxZ: Math.min(box.maxZ, area.maxZ + margin) }));
    bounds = union([...near, ...people])!;
  }
  const center = { x: (bounds.minX + bounds.maxX) / 2, y: bounds.minY + (bounds.maxY - bounds.minY) * 0.3, z: (bounds.minZ + bounds.maxZ) / 2 };
  const radius = Math.max(4, Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, bounds.maxZ - bounds.minZ) / 2);
  const azimuth = pose ? Math.atan2(pose.position.x - pose.target.x, pose.position.z - pose.target.z) : Math.PI / 4;
  const elevation = 38 * Math.PI / 180, focalLength = 35;
  const vertical = getCameraFov(focalLength) * Math.PI / 180, horizontal = 2 * Math.atan(Math.tan(vertical / 2) * filmAspect);
  const distance = radius / Math.sin(Math.min(vertical, horizontal) / 2) * 0.92;
  const position = { x: center.x + Math.sin(azimuth) * Math.cos(elevation) * distance, y: center.y + Math.sin(elevation) * distance, z: center.z + Math.cos(azimuth) * Math.cos(elevation) * distance };
  return viewport.capture({ position, target: center, focalLength }, width, "image/jpeg");
}

/**
 * ACT: 这一镜的场景四视图：以这一镜的主体（跟拍的人；没有就是机位注视点）为中心，从机位那一侧（前）、右、后（反打一侧）、左四个方向斜俯拍24mm，
 * 范围按机位到主体的距离定（周围至少4米、最多18米）。拼成2×2一张。调用前场景已经定位在这一镜的时刻（和关键帧同一时刻）。
 */
export async function captureFourViews(viewport: SceneViewport, scene: SceneDocument, pose: CameraFraming, focus: Vector3Value, longEdge: number, options: { signal?: AbortSignal; step?: () => Promise<void> } = {}) {
  const { signal } = options;
  const azimuth = Math.atan2(pose.position.x - focus.x, pose.position.z - focus.z);
  const reach = Math.min(18, Math.max(4, Math.hypot(pose.position.x - focus.x, pose.position.z - focus.z)));
  const center = { x: focus.x, y: focus.y - 0.35, z: focus.z };
  // 人不算遮挡：主体自己、旁边的群演挡一下没关系。
  const people = scene.objects.filter(object => isPersonShape(object.asset.shape)).map(object => object.id);
  const distance = reach * 1.7, lens = 24, floor = center.y - 0.9;
  const views: { blob: Blob; label: string }[] = [];
  for (const [step, label] of ["前", "右", "后", "左"].entries()) {
    const angle = azimuth + step * Math.PI / 2;
    const ux = Math.sin(angle), uz = Math.cos(angle);
    const wall = viewport.sightBlocked(center, { x: center.x + ux * distance, y: center.y, z: center.z + uz * distance }, people);
    const room = wall === undefined ? Infinity : Math.max(1.2, wall - 0.4);
    let chosen: { position: Vector3Value; focalLength: number } | undefined, fallback: { position: Vector3Value; focalLength: number; hit: number } | undefined;
    for (const degrees of [24, 36, 50]) {
      const elevation = degrees * Math.PI / 180;
      const full = distance * Math.cos(elevation), horizontal = Math.min(full, room);
      const position = { x: center.x + ux * horizontal, y: center.y + Math.tan(elevation) * horizontal, z: center.z + uz * horizontal };
      // 推近了换广角，尽量还拍得下周围。
      const focalLength = Math.max(12, lens * Math.max(0.5, horizontal / full));
      const hit = viewport.sightBlocked(center, position, people);
      if (hit !== undefined) {
        if (!fallback || fallback.hit < hit) fallback = { position, focalLength, hit };
        continue;
      }
      // 画面下沿那条视线落到地面的点：被墙、栏杆挡住就说明下半截是墙。
      const half = getCameraFov(focalLength) * Math.PI / 360, down = elevation + half;
      const along = down < Math.PI / 2 - 0.01 ? (position.y - floor) / Math.tan(down) : 0;
      const bottom = along < horizontal - 0.2 ? viewport.sightBlocked({ x: position.x - ux * along, y: floor + 0.2, z: position.z - uz * along }, position, people) : undefined;
      if (bottom === undefined) { chosen = { position, focalLength }; break; }
      chosen ??= { position, focalLength };
    }
    if (!chosen && fallback) {
      const ratio = Math.max(1.2, fallback.hit - 0.3) / Math.hypot(fallback.position.x - center.x, fallback.position.y - center.y, fallback.position.z - center.z);
      chosen = { position: { x: center.x + (fallback.position.x - center.x) * ratio, y: center.y + (fallback.position.y - center.y) * ratio, z: center.z + (fallback.position.z - center.z) * ratio }, focalLength: Math.max(12, fallback.focalLength * Math.max(0.5, ratio)) };
    }
    signal?.throwIfAborted();
    views.push({ blob: await viewport.capture({ ...chosen!, target: center }, Math.round(longEdge / 2), "image/jpeg"), label });
    await options.step?.();
  }
  return composeImageGrid(views, 2);
}

/**
 * ACT: 预演小样（整片）：按成片逐帧拍成片画面，叠上镜号·景别·焦段、时间码、台词字幕、开头场记板、首尾淡入淡出，编码成一段 24fps 视频。
 * 每帧时间按帧号给，渲染慢不会变成慢动作。
 */
export async function renderRetiredPrevis(viewport: SceneViewport, plan: ProgramPlan, options: { longEdge: number; slate: { title: string; detail: string }; signal: AbortSignal; step?: (frame: HTMLCanvasElement, shotIndex: number) => Promise<void> }): Promise<PrevisVideo> {
  const { cameras, range, segments } = plan;
  const duration = range.end - range.start;
  const { width, height } = getFilmSize(options.longEdge);
  const total = Math.max(1, Math.ceil(duration * previsFps));
  const frame = document.createElement("canvas");
  const output = Object.assign(document.createElement("canvas"), { width, height });
  const context = output.getContext("2d", { alpha: false })!;
  const timecode = (seconds: number) => { const frames = Math.round(seconds * previsFps); const pad = (value: number) => String(value).padStart(2, "0"); return `${pad(Math.floor(frames / previsFps / 3600))}:${pad(Math.floor(frames / previsFps / 60) % 60)}:${pad(Math.floor(frames / previsFps) % 60)}:${pad(frames % previsFps)}`; };
  // 字幕按画面宽度折行，最多两行。
  const wrap = (value: string, max: number) => { const lines: string[] = []; let line = ""; for (const char of value) { if (context.measureText(line + char).width > max && line) { lines.push(line); line = ""; } line += char; } if (line) lines.push(line); return lines.length > 2 ? [lines[0]!, lines[1]!.slice(0, -1) + "…"] : lines; };
  let previs: PrevisRecorder | undefined;
  try {
    previs = await createPrevisRecorder(width, height, previsFps);
    const animationBase = performance.now() / 1000;
    const unit = Math.min(width, height) / 720;
    for (let index = 0; index < total; index++) {
      options.signal.throwIfAborted();
      const time = index / previsFps;
      const shotIndex = segments.findIndex(segment => time >= segment.start && time < segment.end);
      const segment = segments[shotIndex];
      const camera = segment && cameras.find(item => item.id === segment.cameraId);
      // 只定位一次（"end"）：先 start 再 end 两次重算演绎，结果一样，白花一倍时间。
      viewport.seekPerformance(range.start + time, "end");
      let label = "黑场", note = "";
      if (camera) {
        const shot = getCameraShotAt(camera, time);
        const pose = viewport.getCameraPose(camera.id) ?? shot?.frame ?? camera.frame;
        await viewport.captureLayers(pose, options.longEdge, { color: frame }, animationBase + time);
        const angle = describeCameraAngle(pose);
        label = `第${shotIndex + 1}镜  ${describeShotSize(camera, pose.focalLength)}${angle === "平视" ? "" : "·" + angle}  ${Math.round(pose.focalLength)}mm`;
        note = shot?.note ?? "";
      }
      context.fillStyle = "#000"; context.fillRect(0, 0, width, height);
      if (camera) context.drawImage(frame, 0, 0, width, height);
      // 开头0.5秒从黑场淡入、结尾0.5秒淡出到黑场（动态分镜惯例），中间镜头之间仍是硬切。
      const fade = Math.min(1, time / 0.5, (duration - time) / 0.5);
      if (fade < 1) { context.fillStyle = `rgba(0,0,0,${(1 - Math.max(0, fade)).toFixed(3)})`; context.fillRect(0, 0, width, height); }
      // 场记板：开头1.5秒居中叠“成套景 · 日夜内外天气 / 画幅 · 镜头数”，1秒后淡出。
      if (time < 1.5) {
        context.save();
        context.globalAlpha = 1 - Math.max(0, (time - 1) / 0.5);
        context.fillStyle = "rgba(0,0,0,0.45)"; context.fillRect(0, height / 2 - 70 * unit, width, 140 * unit);
        context.fillStyle = "#fff"; context.textAlign = "center"; context.textBaseline = "middle"; context.shadowBlur = 0;
        context.font = `600 ${Math.round(34 * unit)}px system-ui, "Microsoft YaHei", sans-serif`;
        context.fillText(options.slate.title, width / 2, height / 2 - 18 * unit, width * 0.9);
        context.font = `500 ${Math.round(20 * unit)}px system-ui, "Microsoft YaHei", sans-serif`;
        context.fillText(options.slate.detail, width / 2, height / 2 + 26 * unit, width * 0.9);
        context.restore();
      }
      // 烧录：左上镜号景别焦段，右上时间码，底部台词。
      context.font = `600 ${Math.round(22 * unit)}px system-ui, "Microsoft YaHei", sans-serif`;
      context.textBaseline = "top";
      context.shadowColor = "rgba(0,0,0,0.85)"; context.shadowBlur = 4 * unit;
      context.fillStyle = "#fff"; context.textAlign = "left"; context.fillText(label, 24 * unit, 20 * unit);
      context.textAlign = "right"; context.fillText(timecode(time), width - 24 * unit, 20 * unit);
      if (note) {
        context.font = `500 ${Math.round(30 * unit)}px system-ui, "Microsoft YaHei", sans-serif`;
        context.textAlign = "center"; context.textBaseline = "bottom";
        const lines = wrap(note, width * 0.8);
        // 竖屏字幕放在安全区下沿（再往下会被平台的文案、按钮挡住）。
        const bottom = height < width ? height - 36 * unit : height * 0.76;
        lines.forEach((line, row) => context.fillText(line, width / 2, bottom - (lines.length - 1 - row) * 40 * unit));
      }
      context.shadowBlur = 0;
      await previs.add(output, index);
      await options.step?.(camera ? frame : output, shotIndex);
    }
    return await previs.finish();
  } finally { previs?.close(); }
}

// ---------------------------------------------------------------------------------------------------------------
// Hook: one call from sceneStudio runExport
// ---------------------------------------------------------------------------------------------------------------

export type RetiredAsset = { file: File; label: string; path: string };
export type RetiredExportResult = { scene: RetiredAsset[]; shots: RetiredAsset[][]; docs: File[] };

export type RetiredExportContext = {
  picks: ReadonlySet<RetiredExportItem>;
  view: SceneViewport;
  scene: SceneDocument;
  plan: ProgramPlan;
  timeline: ProgramTimeline;
  width: number;
  signal: AbortSignal;
  filmFormat: string;
  sceneName: string;
  stamp: string;
  date: Date;
  worldHour: number;
  /** 最近一次导出的预演小样文件名（剪辑表的源素材名对上它）。 */
  previsClipName: string;
  captureShot: (index: number, segment: { start: number; end: number; cameraId: string }) => Promise<{ row: RetiredShotRow; blob: Blob; pose: CameraFraming; subjectAt: Vector3Value }>;
  slice: () => Promise<void>;
  advance: (phase: string, units?: number) => void;
  showPreview: (source: HTMLCanvasElement | Blob) => void;
};

/**
 * FORK-ONLY hook called from sceneStudio.vue runExport while the capture batch is open (after renderProgram).
 * Returns the scene-level and per-shot assets to append to 2.1's export bundle, plus the documents (script, shot
 * list, EDL) that are delivered as files (ZIP/download/workspace), never as image nodes.
 */
export async function runRetiredExports(ctx: RetiredExportContext): Promise<RetiredExportResult> {
  const result: RetiredExportResult = { scene: [], shots: ctx.plan.segments.map(() => []), docs: [] };
  const { picks, view, scene, plan, width, signal } = ctx;
  if (!picks.size) return result;
  const { cameras, range, segments } = plan;
  const pad = (value: number) => String(value).padStart(segments.length >= 100 ? 3 : 2, "0");
  const info = sceneInfo(scene, ctx.worldHour);
  // 1) 场景微缩图
  if (picks.has("overview")) {
    ctx.advance(translate("场景微缩图"), 0);
    const overview = await captureOverview(view, scene, plan, width);
    if (overview) {
      ctx.showPreview(overview);
      result.scene.push({ path: "整场/场景微缩图.jpg", file: new File([overview], `整场${ctx.sceneName}-场景微缩图.jpg`, { type: "image/jpeg" }), label: `场景微缩图 · ${info.label}` });
    }
    ctx.advance(translate("场景微缩图"), 4);
    await ctx.slice();
  }
  // 2) 逐镜：四视图、镜头表小图、分镜脚本要的每一行
  const rows: RetiredShotRow[] = [];
  if (picks.has("views") || picks.has("script") || picks.has("shotList")) {
    for (const [index, segment] of segments.entries()) {
      signal.throwIfAborted();
      const at = t`第${index + 1}/${segments.length}镜`;
      ctx.advance(t`${at} · 分镜图`, 0);
      const { row, blob, pose, subjectAt } = await ctx.captureShot(index, segment);
      ctx.showPreview(blob);
      ctx.advance(t`${at} · 分镜图`, 3);
      if (picks.has("views")) {
        const views = await captureFourViews(view, scene, pose, subjectAt, width, { signal, step: async () => { ctx.advance(t`${at} · 四视图`, 2); await ctx.slice(); } });
        ctx.showPreview(views);
        result.shots[index]!.push({ path: `第${pad(index + 1)}镜/四视图.jpg`, file: new File([views], `第${pad(index + 1)}镜-四视图.jpg`, { type: "image/jpeg" }), label: `第${index + 1}镜 · 四视图` });
      }
      if (picks.has("shotList")) { row.image = await blobToDataUrl(await view.capture(pose, 640, "image/jpeg")); ctx.advance(t`${at} · 镜头表`, 1.5); }
      rows.push(row);
      await ctx.slice();
    }
  }
  // 3) 文档（纯函数）
  if (picks.has("script") && rows.length) result.docs.push(new File([storyboardScript(rows, info.label, ctx.filmFormat)], `分镜脚本${ctx.sceneName}-${ctx.stamp}.md`, { type: "text/markdown" }));
  if (picks.has("shotList")) result.docs.push(createShotListFile({ scene, rows, cameras, date: ctx.date, stamp: ctx.stamp, sceneName: ctx.sceneName, filmFormat: ctx.filmFormat, info }));
  // 4) 预演小样（整片 24fps，最慢，放最后）
  let previsName: string | undefined;
  if (picks.has("previs")) {
    ctx.advance(translate("预演小样"), 0);
    const video = await renderRetiredPrevis(view, plan, {
      longEdge: width, signal,
      slate: { title: info.label, detail: `画幅 ${ctx.filmFormat} · ${segments.length} 个镜头 · ${Math.round(range.end - range.start)} 秒` },
      step: async (frame, shotIndex) => {
        ctx.showPreview(frame);
        ctx.advance(shotIndex >= 0 ? `${t`第${shotIndex + 1}/${segments.length}镜`} · ${translate("预演小样")}` : `${translate("预演小样")} · ${translate("黑场")}`);
        await ctx.slice();
      },
    });
    previsName = `整场${ctx.sceneName}-预演小样-${ctx.stamp}.${video.extension}`;
    result.scene.push({ path: `整场/预演小样-${ctx.stamp}.${video.extension}`, file: new File([video.blob], previsName, { type: video.mimeType }), label: `预演小样 · ${segments.length} 个镜头 · ${Math.round(range.end - range.start)} 秒` });
  }
  // 剪辑表的源素材名对上预演小样的文件名（提前导出过时用 ctx.previsClipName 兜底）。
  if (picks.has("edl")) result.docs.push(createEdlFile({ plan, stamp: ctx.stamp, clip: previsName ?? ctx.previsClipName, sceneName: ctx.sceneName, label: info.label }));
  return result;
}

function blobToDataUrl(blob: Blob) { return new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob); }); }
