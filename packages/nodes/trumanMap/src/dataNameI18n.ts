import { locale, translate } from "@mymypanda/i18n/vue";

/**
 * ACT: 预演生成器写进场景文档的名字（物件、分组、机位、动线、片段、时间轴分组）是数据，不是界面文案：
 * 编译期模板转换不处理它们，所以英文界面下会留下中文。生成名字时用 localeName() 按当前界面语言取值；
 * 识别生成数据的逻辑（前缀、分组名、片段名）仍以中文原文为规范键，下面这些判断同时接受原文和译文，
 * 让中英文界面下建好的场景互相还能识别。
 */
export function localeName(text: string): string {
  return translate(text);
}

/** 把名字的几段拼起来：中文不加空格，其他语言用空格分开（英文名字更好读）。 */
export function nameJoin(...parts: (string | undefined | null)[]): string {
  const clean = parts.filter((part): part is string => !!part);
  return clean.join(locale.value === "zh-CN" || locale.value === "zh-TW" ? "" : " ");
}

/** 规范中文键及其当前译文（译文与原文相同或为空时只有原文）。 */
export function nameVariants(key: string): string[] {
  const translated = translate(key);
  return !translated || translated === key ? [key] : [key, translated];
}

export function nameIs(value: string | null | undefined, key: string): boolean {
  return typeof value === "string" && nameVariants(key).includes(value);
}

export function nameStartsWith(value: string | null | undefined, key: string): boolean {
  return typeof value === "string" && nameVariants(key).some(prefix => value.startsWith(prefix));
}

export function stripNamePrefix(value: string, key: string): string {
  const hit = nameVariants(key).sort((left, right) => right.length - left.length).find(prefix => value.startsWith(prefix));
  return hit ? value.slice(hit.length).replace(/^\s+/, "") : value;
}

/** 名字是中文原词之一（或其译文）。 */
export function nameOneOf(value: string | null | undefined, keys: readonly string[]): boolean {
  return keys.some(key => nameIs(value, key));
}

/** 文本里提到任一中文原词（或它的译文）：片段名/摘要按界面语言显示，两种写法都认。 */
export function nameMentions(text: string, keys: readonly string[], flags = ""): boolean {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return keys.some(key => nameVariants(key).some(value => new RegExp(escape(value), flags).test(text)));
}

/** 生成数据用的前缀/分组名（中文原文即规范键）。 */
export const cameraCoveragePrefix = "分镜·";
export const cameraShotPrefix = "镜头·";
export const cameraManualPrefix = "机位 ";
export const dialogueTrackPrefix = "台词·";
export const dialogueFolderKey = "台词动作";

/** 手动新增的机位名（“机位 1” / “Camera 1”）。 */
export function manualCameraName(number: number): string {
  return nameJoin(translate(cameraManualPrefix), String(number));
}

/** 从手动机位名里读出编号（中英文界面建好的机位都认）；不是手动机位返回 undefined。 */
export function manualCameraNumber(name: string | null | undefined): number | undefined {
  if (!name) return undefined;
  for (const prefix of nameVariants(cameraManualPrefix)) {
    const rest = name.startsWith(prefix) ? name.slice(prefix.length).trim() : "";
    if (/^\d+$/.test(rest)) return Number(rest);
  }
  return undefined;
}
