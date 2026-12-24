import { t, translateMessage } from "@/lib/i18n";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath } from "@mymypanda/file";
import { dirname, join } from "node:path";
import conf from "@/utils/conf";
import { isEnabled } from "@/utils/multiTenant/mode";
import { lockWorkspaceFiles, resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";
import { readWorkspacePersonalizationBlockSync } from "@/utils/workspace/workspaceSettings";
import { isSaasEnabled } from "../../../../aics/saas.ts";
import { currentSaasWorkspaceId } from "../../../../aics/request-context.ts";
import {
  PERSONALIZATION_DOCUMENTS,
  memoryEnabled,
  personalizationBaseDirectory,
  personalizationDocumentPath,
  type PersonalizationDocument,
} from "@/utils/personalizationPath";

export { PERSONALIZATION_DOCUMENTS, memoryEnabled, personalizationBaseDirectory, personalizationDocumentPath };
export type { PersonalizationDocument };

const labels = { memory: "全局记忆", agents: "全局 AGENTS.md" };
export const maxDocumentLength = 20000;

// ACT: 全局记忆与全局 AGENTS.md 是单机使用者自己的；多租户下所有账号共用同一个数据目录，还没有按账号保存，
// 所以对话里一律不读不写，避免一个账号的记忆出现在另一个账号的对话里。以后要支持时改为按账号存进数据库。
// SaaS 模式下文档按工作区存放（见 personalizationBaseDirectory），开关也读该工作区自己的设置文档。
export function isMemoryEnabled() {
  if (isEnabled()) return false;
  if (isSaasEnabled()) {
    // No verified request context (background work with no tenant): fail closed, never read the
    // shared install-global switch.
    const workspaceId = currentSaasWorkspaceId();
    if (!workspaceId) return false;
    try {
      const base = personalizationBaseDirectory({ dataDirectory: dirname(conf.path), saas: true, workspaceId });
      return memoryEnabled(readWorkspacePersonalizationBlockSync(base));
    } catch {
      // An unreadable workspace settings file or a malformed workspace id must not turn memory on.
      return false;
    }
  }
  return memoryEnabled(conf.get("settings", {}).personalization);
}

function result(content: string) {
  return { content, revision: createHash("sha256").update(content).digest("hex") };
}

async function documentPath(document: PersonalizationDocument) {
  const saas = isSaasEnabled();
  const base = personalizationBaseDirectory({ dataDirectory: dirname(conf.path), saas, workspaceId: currentSaasWorkspaceId() });
  if (!Object.hasOwn(PERSONALIZATION_DOCUMENTS, document)) throw Object.assign(new Error("个性化文档类型无效"), { status: 400 });
  await mkdir(base, { recursive: true, ...(saas ? { mode: 0o700 } : {}) });
  const directories = [base, ...(document === "memory" ? [join(base, "memories")] : [])];
  for (const entry of directories) {
    const info = await lstat(entry).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return null; throw err; });
    if (info?.isSymbolicLink()) throw Object.assign(new Error("不能通过符号链接访问个性化文档"), { status: 403 });
    if (info && !info.isDirectory()) throw Object.assign(new Error("个性化文档所在路径不是目录"), { status: 400 });
  }
  return (await resolveWorkspacePath(await realpath(base), PERSONALIZATION_DOCUMENTS[document], true)).path;
}

async function readContent(path: string) {
  const info = await lstat(path).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return null; throw err; });
  if (!info) return "";
  if (info.isSymbolicLink()) throw Object.assign(new Error("不能通过符号链接访问个性化文档"), { status: 403 });
  if (!info.isFile()) throw Object.assign(new Error("个性化文档必须是普通文件"), { status: 400 });
  if (info.size > maxDocumentLength * 3 + 3) throw Object.assign(new Error(t`The personalization document cannot exceed ${maxDocumentLength} characters`), { status: 413 });
  const content = (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  if (content.length > maxDocumentLength) throw Object.assign(new Error(t`The personalization document cannot exceed ${maxDocumentLength} characters`), { status: 413 });
  return content;
}

function documentError(action: "read" | "save", document: PersonalizationDocument, cause: unknown) {
  const err = cause as NodeJS.ErrnoException & { status?: number; aicsError?: unknown };
  const label = translateMessage(labels[document] ?? "个性化文档");
  const message = translateMessage(err?.message ?? String(cause));
  return Object.assign(new Error(action === "read" ? t`Failed to read ${label}: ${message}` : t`Failed to save ${label}: ${message}`, { cause }), { status: err?.status, code: err?.code, aicsError: err?.aicsError });
}

export async function readDocument(document: PersonalizationDocument) {
  if (isEnabled()) return result("");
  try {
    return result(await readContent(await documentPath(document)));
  } catch (err) { throw documentError("read", document, err); }
}

export async function saveDocument(document: PersonalizationDocument, content: string, revision: string) {
  if (isEnabled()) throw Object.assign(new Error("当前账号尚未开放此功能"), { status: 403 });
  try {
    content = content.replace(/^\uFEFF/, "");
    if (content.length > maxDocumentLength) throw Object.assign(new Error(t`The personalization document cannot exceed ${maxDocumentLength} characters`), { status: 413 });
    const path = await documentPath(document);
    const release = lockWorkspaceFiles([path]);
    try {
      const current = result(await readContent(path));
      if (revision !== current.revision) throw Object.assign(new Error("文档已被其他操作更新，请重新加载后再保存，避免覆盖最新内容"), { status: 409 });
      await mkdir(dirname(path), { recursive: true });
      await writeWorkspaceFile(await documentPath(document), content);
      return result(content);
    } finally { release(); }
  } catch (err) { throw documentError("save", document, err); }
}
