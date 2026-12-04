/**
 * 凭据与角色读取。
 *
 * 仓库和角色接口都只认 POESESSID；没有会话就拿不到私密仓库。
 * 解析顺序：环境变量 → .pi/poe/session.json。首次写入后不再需要手动操作。
 */

import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const BASE = "https://www.pathofexile.com";

// === 类型 ===

interface PoeSession {
  sessid: string;
  account?: string;
  savedAt?: string;
  /** 上次真实验证通过的时间（列表接口不算，它对过期会话也返回 200）。 */
  verifiedAt?: string;
  source: "env" | "cache";
}

const SESSID_PATTERN = /^[0-9a-f]{32}$/i;

/**
 * 把用户粘过来的各种写法收敛成 32 位十六进制。
 * 浏览器 DevTools 复制的是整条 Cookie，cURL 复制的是 `-H 'Cookie: …'`，
 * 从文档里抄的常常只剩 `POESESSID=…`，三种都要能吃。
 */
export function normalizeSessid(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  // cURL：-H 'Cookie: …' / --cookie '…' / -b '…'
  const curl =
    value.match(/-(?:H|b)\s*(['"])(.*?)\1/is) ?? value.match(/--cookie\s*(['"])(.*?)\1/is);
  if (curl) value = curl[2];
  value = value.replace(/^\s*cookie\s*:\s*/i, "");
  value = value.replace(/^['"]|['"]$/g, "").trim();
  const pair = value.match(/POESESSID\s*=\s*([^;\s"']+)/i);
  if (pair) value = pair[1];
  value = value.replace(/^['"]|['"]$/g, "").trim();
  return SESSID_PATTERN.test(value) ? value.toLowerCase() : null;
}

function sessionPath(cwd = process.cwd()): string {
  return resolve(cwd, ".pi/poe/session.json");
}

export async function loadSession(cwd = process.cwd()): Promise<PoeSession | null> {
  const envSession = process.env.POE_SESSID;
  if (envSession) {
    return { sessid: envSession, account: process.env.POE_ACCOUNT, source: "env" };
  }
  try {
    const parsed = JSON.parse(await readFile(sessionPath(cwd), "utf8")) as PoeSession;
    if (parsed.sessid) return { ...parsed, source: "cache" };
  } catch {
    /* 没有缓存 */
  }
  return null;
}

export async function saveSession(
  cwd: string,
  sessid: string,
  account?: string,
  options: { verified?: boolean } = {},
): Promise<PoeSession> {
  const file = sessionPath(cwd);
  await mkdir(dirname(file), { recursive: true });
  const session: PoeSession = {
    sessid,
    account,
    savedAt: new Date().toISOString(),
    verifiedAt: options.verified ? new Date().toISOString() : undefined,
    source: "cache",
  };
  await writeFile(file, JSON.stringify(session, null, 2), "utf8");
  try {
    await chmod(file, 0o600);
  } catch {
    /* Windows 上 chmod 语义有限，忽略 */
  }
  return session;
}

export async function clearSession(cwd = process.cwd()): Promise<void> {
  await rm(sessionPath(cwd), { force: true });
}

function ua(): string {
  const contact = process.env.POE_CONTACT ?? "local";
  return `OAuth pi-poe/0.1 (contact: ${contact})`;
}

/** 站点用 POST 拿角色数据；GET 会命中旧快照，背包物品会显示为未鉴定。 */
async function postForm(
  path: string,
  sessid: string,
  params: Record<string, string>,
): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "User-Agent": ua(),
      Cookie: `POESESSID=${sessid}`,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Accept: "application/json",
    },
    body: new URLSearchParams(params),
  });
  if (res.status === 403) throw new Error("会话失效：POESESSID 已过期（登出网站即失效）");
  if (res.status === 404) throw new Error("未找到对应内容：检查账号名、角色名或联盟");
  if (res.status === 429) throw new Error("被限流，稍后重试");
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return res.json();
}

async function getJson(path: string, sessid: string): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "User-Agent": ua(), Cookie: `POESESSID=${sessid}`, Accept: "application/json" },
  });
  if (res.status === 403) throw new Error("会话失效：POESESSID 已过期（登出网站即失效）");
  if (res.status === 404) throw new Error("未找到对应内容：检查账号名、角色名或联盟");
  if (res.status === 429) throw new Error("被限流，稍后重试");
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return res.json();
}

interface CharacterSummary {
  name: string;
  level: number;
  class: string;
  league?: string;
}

// === 账号推断 ===

/** 尽力从会话里推断账号名；失败返回 null，不影响其他功能。 */
export async function detectAccount(sessid: string): Promise<string | null> {
  for (const path of ["/api/profile", "/api/account", "/api/me"]) {
    try {
      const data = await getJson(path, sessid);
      const name = data?.name ?? data?.account?.name ?? data?.accountName;
      if (typeof name === "string" && name.trim()) return name.trim();
    } catch {
      /* 端点不存在或未登录，继续尝试下一个 */
    }
  }
  return null;
}

// === 角色 ===

/** 不带 accountName 时，服务端按会话返回账号自己的角色。 */
export async function listCharacters(
  sessid: string,
  account?: string,
): Promise<CharacterSummary[]> {
  const data = await postForm("/character-window/get-characters", sessid, {
    ...(account ? { accountName: account } : {}),
    realm: "pc",
  });
  if (!Array.isArray(data)) throw new Error("角色列表格式异常");
  return data.map((c: any) => ({
    name: String(c.name),
    level: Number(c.level ?? 0),
    class: String(c.class ?? ""),
    league: c.league ? String(c.league) : undefined,
  }));
}

/** 接口给字符串，缓存里出现过 { description } 对象；两种都要能读。 */
export type RawMod = string | { description?: string; text?: string };

interface RawCharacterItem {
  inventoryId?: string;
  identified?: boolean;
  name?: string;
  baseType?: string;
  typeLine?: string;
  frameType?: number;
  ilvl?: number;
  icon?: string;
  implicitMods?: RawMod[];
  explicitMods?: RawMod[];
  craftedMods?: RawMod[];
  fracturedMods?: RawMod[];
  enchantMods?: RawMod[];
  corrupted?: boolean;
}

/** 取角色当前装备与背包物品。 */
// === 装备与背包 ===

interface CharacterItems {
  items: RawCharacterItem[];
  /** 金币：洗点要用，记录一次省得再问。 */
  gold?: number;
  /**
   * 会话是否真的生效。
   * 过期的 POESESSID 不会报错，接口只是换回未登录版本：只给装备、不给背包，
   * 而且响应里没有 inventory 字段。抓包对比确认过这一点。
   */
  authenticated: boolean;
}

/**
 * 从浏览器导出的 HAR 里捞 POESESSID。
 * Chrome 的「Export HAR (sanitized)」会删掉 Cookie 头，此时返回 sanitized=true，
 * 调用方应当提示重新导出而不是报「格式错误」。
 */
export function extractSessionFromHar(text: string): {
  sessid?: string;
  account?: string;
  sanitized: boolean;
} {
  let entries: any[];
  try {
    const har = JSON.parse(text);
    entries = har?.log?.entries ?? [];
  } catch {
    throw new Error("HAR 不是合法 JSON");
  }
  if (!Array.isArray(entries) || entries.length === 0) return { sanitized: true };
  let sessid: string | undefined;
  let account: string | undefined;
  for (const entry of entries) {
    const request = entry?.request ?? {};
    const cookies = Array.isArray(request.cookies) ? request.cookies : [];
    for (const cookie of cookies) {
      if (cookie?.name === "POESESSID" && typeof cookie.value === "string") sessid ??= cookie.value;
    }
    const headers = Array.isArray(request.headers) ? request.headers : [];
    for (const header of headers) {
      if (String(header?.name).toLowerCase() !== "cookie") continue;
      const hit = String(header.value ?? "").match(/POESESSID=([0-9a-f]{32})/);
      if (hit) sessid ??= hit[1];
    }
    if (!account) {
      const body = String(request?.postData?.text ?? "");
      const hit = body.match(/accountName=([^&]+)/);
      if (hit) account = decodeURIComponent(hit[1]);
    }
    if (sessid && account) break;
  }
  return { sessid, account, sanitized: !sessid };
}

export async function getCharacterState(
  sessid: string,
  character: string,
  account?: string,
): Promise<CharacterItems> {
  const data = await postForm("/character-window/get-items", sessid, {
    ...(account ? { accountName: account } : {}),
    realm: "pc",
    character,
  });
  return {
    items: Array.isArray(data?.items) ? (data.items as RawCharacterItem[]) : [],
    authenticated: data?.inventory != null,
    gold: Number.isFinite(Number(data?.inventory?.gold)) ? Number(data.inventory.gold) : undefined,
  };
}

// === 选择角色 ===

interface PassiveTree {
  character: number;
  ascendancy: number;
  alternate_ascendancy: number;
  hashes: number[];
  hashes_ex?: number[];
  mastery_effects?: Record<string, number>;
  skill_overrides?: Record<string, unknown>;
  items?: unknown[];
  jewel_data?: Record<string, unknown>;
}

/** 天赋与专精。站点用 GET，返回 hashes 与 mastery_effects。 */
export async function getPassiveSkills(
  sessid: string,
  character: string,
  account?: string,
): Promise<PassiveTree> {
  const params = new URLSearchParams({ character, realm: "pc" });
  if (account) params.set("accountName", account);
  const data = await getJson(`/character-window/get-passive-skills?${params.toString()}`, sessid);
  return data as PassiveTree;
}

export function pickCharacter(
  characters: CharacterSummary[],
  options: { character?: string; league?: string } = {},
): CharacterSummary | null {
  if (characters.length === 0) return null;
  if (options.character) {
    const exact = characters.find((c) => c.name === options.character);
    if (exact) return exact;
    const loose = characters.find((c) => c.name.toLowerCase() === options.character!.toLowerCase());
    if (loose) return loose;
  }
  const pool = options.league ? characters.filter((c) => c.league === options.league) : characters;
  const candidates = pool.length > 0 ? pool : characters;
  return candidates.toSorted((a, b) => b.level - a.level)[0] ?? null;
}
