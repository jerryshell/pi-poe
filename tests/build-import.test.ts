import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshBuild, importCharacterBuild, type PobCall } from "../src/build-import.ts";
import type { BuildContext } from "../src/evaluate.ts";
import { loadBuildFile, saveBuildFile } from "../src/store.ts";
import type { SyncState } from "../src/sync.ts";

const STATS = [
  "Life: 755",
  "EnergyShield: 149",
  "FireResist: 75",
  "ColdResist: 75",
  "LightningResist: 75",
  "ChaosResist: 8",
].join("\n");

const SYNCED = {
  character: "xQxiNec",
  level: 29,
  klass: "Witch",
  league: "Covens",
  worn: {},
  candidates: {},
  syncedAt: "2026-01-01T00:00:00.000Z",
} as unknown as SyncState;

interface ToolText {
  content: { type: "text"; text: string }[];
}

function textOf(value: string): ToolText {
  return { content: [{ type: "text", text: value }] };
}

/** 假 PoB：按工具名回话，失败的组合直接抛。 */
function fakePob(options: { calls?: string[]; stats?: string } = {}): PobCall {
  return async (tool, args) => {
    options.calls?.push(tool);
    const text =
      tool === "lua_import_character"
        ? "Import successful"
        : tool === "lua_get_build_info"
          ? "Class: Witch\nLevel: 29"
          : tool === "lua_get_stats"
            ? args.category === "all"
              ? (options.stats ?? STATS)
              : "TotalDPS: 100"
            : tool === "get_skill_setup"
              ? ""
              : tool === "get_stat_breakdown"
                ? "Current output value: 143"
                : null;
    if (text == null) throw new Error(`${tool} 不可用`);
    return { content: [{ type: "text", text }] };
  };
}

function brokenPob(calls: string[] = []): PobCall {
  return async (tool) => {
    calls.push(tool);
    throw new Error("unknown tool");
  };
}

const OLD: BuildContext = {
  name: "xQxiNec",
  class: "Witch",
  level: 26,
  league: "Covens",
  life: 641,
  energyShield: 101,
  resist: { fire: 75, cold: 75, lightning: 75, chaos: 8 },
};

let cwd = "";
const saved = { sessid: process.env.POE_SESSID, account: process.env.POE_ACCOUNT };

beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "pi-poe-build-"));
  // 会话与账号只从文件或显式参数来，环境变量会让用例互相污染
  delete process.env.POE_SESSID;
  delete process.env.POE_ACCOUNT;
});

afterAll(async () => {
  if (saved.sessid) process.env.POE_SESSID = saved.sessid;
  if (saved.account) process.env.POE_ACCOUNT = saved.account;
  await rm(cwd, { recursive: true, force: true });
});

describe("角色导入", () => {
  test("stats 与 build info 写进快照，属性走 breakdown", async () => {
    const { build, mainGroup } = await importCharacterBuild(fakePob(), {
      cwd,
      account: "acc",
      character: "xQxiNec",
    });
    expect(build.life).toBe(755);
    expect(build.energyShield).toBe(149);
    expect(build.level).toBe(29);
    expect(build.resist).toEqual({ fire: 75, cold: 75, lightning: 75, chaos: 8 });
    expect(build.attributes).toEqual({ str: 143, dex: 143, int: 143 });
    expect(mainGroup).toBeUndefined();

    const stored = await loadBuildFile(cwd);
    expect(stored?.life).toBe(755);
  });

  test("组内多个主动技能时按选中项算伤害，取真正出伤害的组", async () => {
    const setup = [
      "**Group 1**",
      "  Active Skills: Shield Charge, Convocation",
      "**Group 3**",
      "  Active Skills: Vaal Absolution, Absolution",
    ].join("\n");
    let selected = { group: 0, skill: 0 };
    const call: PobCall = async (tool, args) => {
      if (tool === "lua_import_character") return textOf("Import successful");
      if (tool === "lua_get_build_info") return textOf("Class: Witch\nLevel: 29");
      if (tool === "get_skill_setup") return textOf(setup);
      if (tool === "set_main_skill") {
        selected = { group: Number(args.group_index), skill: Number(args.active_skill_index) };
        return textOf("ok");
      }
      if (tool === "lua_get_stats" && args.category === "offense") {
        const dps = selected.group === 3 ? (selected.skill === 2 ? 2313 : 0) : 100;
        return textOf(`TotalDPS: ${dps}`);
      }
      if (tool === "lua_get_stats") return textOf(STATS);
      if (tool === "get_stat_breakdown") return textOf("Current output value: 143");
      throw new Error(`${tool} 不可用`);
    };

    const { build, mainGroup } = await importCharacterBuild(call, {
      cwd,
      account: "acc",
      character: "xQxiNec",
    });
    expect(build.mainSkill).toBe("Absolution");
    expect(mainGroup).toBe(3);
    expect(selected).toEqual({ group: 3, skill: 2 });
  });

  test("拿不到生命就报错，不写半成品", async () => {
    const calls: string[] = [];
    await expect(
      importCharacterBuild(fakePob({ calls, stats: "EnergyShield: 149" }), {
        cwd,
        account: "acc",
        character: "xQxiNec",
      }),
    ).rejects.toThrow(/没有返回 Life/);
    expect(calls).toContain("lua_get_stats");
  });
});

describe("快照新鲜度", () => {
  test("等级一致时一次 PoB 都不调", async () => {
    await saveBuildFile(cwd, { ...OLD, level: 29 });
    const calls: string[] = [];
    const { build, note } = await freshBuild(fakePob({ calls }), { cwd, state: SYNCED });
    expect(build?.level).toBe(29);
    expect(note).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test("等级落后时自动补导，并按新快照返回", async () => {
    await saveBuildFile(cwd, OLD);
    const calls: string[] = [];
    const { build, note } = await freshBuild(fakePob({ calls }), {
      cwd,
      state: SYNCED,
      account: "acc",
    });
    expect(calls).toContain("lua_import_character");
    expect(note).toContain("已自动重导");
    expect(build?.level).toBe(29);
    expect(build?.life).toBe(755);
    expect((await loadBuildFile(cwd))?.level).toBe(29);
  });

  test("补导失败时退回旧快照，并说清数字来自旧快照", async () => {
    await saveBuildFile(cwd, OLD);
    const calls: string[] = [];
    const { build, note } = await freshBuild(brokenPob(calls), {
      cwd,
      state: SYNCED,
      account: "acc",
    });
    expect(calls.length).toBeGreaterThan(0);
    expect(note).toContain("自动重导失败");
    expect(note).toContain("旧快照");
    expect(note).toContain("PoB MCP 未连接");
    expect(build?.level).toBe(26);
    expect((await loadBuildFile(cwd))?.level).toBe(26);
  });

  test("没有账号名时不猜，直接提示手动导入", async () => {
    await saveBuildFile(cwd, OLD);
    const calls: string[] = [];
    const { build, note } = await freshBuild(fakePob({ calls }), { cwd, state: SYNCED });
    expect(note).toContain("没有账号名");
    expect(calls).toEqual([]);
    expect(build?.level).toBe(26);
  });

  test("没有同步结果就不判新鲜度", async () => {
    await saveBuildFile(cwd, OLD);
    const { build, note } = await freshBuild(brokenPob(), { cwd, state: null });
    expect(build?.level).toBe(26);
    expect(note).toBeUndefined();
  });
});
