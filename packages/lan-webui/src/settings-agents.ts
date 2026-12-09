import {
  DEFAULT_SUBAGENT_TOOLS,
  SUBAGENT_ASSIGNABLE_TOOLS,
  SUBAGENT_INHERIT_TOKEN,
  SUBAGENT_THINKING_LEVELS,
  type UserSkillRecord,
  type UserSubagentRecord,
} from "@pi-desktop/shared";
import { LanError } from "./ports.js";
import type { LanHost } from "./workspace.js";

/**
 * Browser Settings for the agent's capabilities on a headless Host: the
 * user's global skills and subagent definitions, plus the shipped subagents'
 * on/off switch. Every call is one of host-core's existing `skills.*` /
 * `agents.*` RPCs, which also validate names, sizes and documents; the
 * headless launch reads the same registries (`skills.active`,
 * `agents.active`), so a change applies to the next turn.
 */
export type LanAgentSettingsDeps = {
  getHost(): LanHost | null;
  /** The subagents the agent runtime ships, for their on/off switch. */
  builtinSubagents?(): ReadonlyArray<{ name: string; description: string }>;
  /** Called after any change, so cached launches refresh. */
  changed?(): Promise<void> | void;
};

/** host-core's caps (`MAX_SKILL_BYTES`, subagent documents) with headroom for JSON. */
const MAX_BODY = 128 * 1024;
const MAX_NAME = 120;
const MAX_DESCRIPTION = 400;
const MAX_TOKENS_CAP = 200_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PIN = /^[^/\s]{1,200}\/\S{1,200}$/;

const invalid = (): never => {
  throw new LanError(400, "INVALID_ARGUMENT");
};
const line = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length <= max && !/[\x00-\x1f\x7f]/.test(trimmed) ? trimmed : invalid();
};
const document = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > MAX_BODY || /\x00/.test(value) || !value.trim()) return invalid();
  return value;
};
const id = (value: string): string => (ID.test(value) ? value : invalid());

/** A host-core validation refusal becomes 400; anything else stays a failure. */
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const candidate = error as { errorCode?: unknown; data?: { errorCode?: unknown }; message?: unknown };
    const code = String(candidate?.errorCode ?? candidate?.data?.errorCode ?? "");
    const message = String(candidate?.message ?? "");
    if (/SKILL_INVALID|SUBAGENT_INVALID|INVALID_PARAMS/.test(`${code} ${message}`)) throw new LanError(400, "INVALID_ARGUMENT");
    if (/already exists|EXISTS|CONFLICT/i.test(`${code} ${message}`)) throw new LanError(409, "CONFLICT");
    throw error;
  }
}

const publicSkill = (skill: UserSkillRecord) => ({
  id: skill.id,
  name: skill.name,
  description: skill.description ?? "",
  enabled: skill.enabled,
  source: skill.source,
  sizeBytes: skill.sizeBytes,
  updatedAt: skill.updatedAt,
});

const publicSubagent = (subagent: UserSubagentRecord) => ({
  id: subagent.id,
  name: subagent.name,
  description: subagent.description,
  enabled: subagent.enabled,
  tools: subagent.tools.filter((tool) => tool !== SUBAGENT_INHERIT_TOKEN),
  inheritTools: subagent.tools.includes(SUBAGENT_INHERIT_TOKEN),
  model: subagent.model ?? "",
  thinkingLevel: subagent.thinkingLevel ?? "",
  maxTokens: subagent.maxTokens ?? null,
  updatedAt: subagent.updatedAt,
});

export function createLanAgentSettings(deps: LanAgentSettingsDeps) {
  const host = (): LanHost => deps.getHost() ?? (() => {
    throw new LanError(503, "HOST_UNAVAILABLE");
  })();
  const changed = async () => {
    await deps.changed?.();
  };

  // ---------- skills (global level) ----------
  async function skills() {
    const result = await host().call<{ skills: UserSkillRecord[] }>("skills.list", { level: "global" });
    return { skills: (result.skills ?? []).map(publicSkill) };
  }
  async function readSkill(skillId: string) {
    const result = await host().call<{ skill: UserSkillRecord | null; body: string | null }>("skills.read", { id: id(skillId), level: "global" });
    if (!result.skill) throw new LanError(404, "NOT_FOUND");
    return { skill: publicSkill(result.skill), body: result.body ?? "" };
  }
  function skillInput(body: Record<string, unknown>, creating: boolean) {
    const name = line(body.name, MAX_NAME);
    if (creating && !name) invalid();
    const description = line(body.description, MAX_DESCRIPTION);
    const content = document(body.body);
    if (creating && content === undefined) invalid();
    return {
      ...(name ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(content !== undefined ? { body: content } : {}),
      level: "global",
    };
  }
  async function createSkill(body: Record<string, unknown>) {
    const skill = { ...skillInput(body, true), enabled: true };
    const result = await guarded(() => host().call<{ skill: UserSkillRecord }>("skills.create", { skill }));
    await changed();
    return { skill: publicSkill(result.skill) };
  }
  async function updateSkill(skillId: string, body: Record<string, unknown>) {
    id(skillId);
    const call = host();
    let record: UserSkillRecord | undefined;
    const input = skillInput(body, false);
    if (Object.keys(input).length > 1) {
      record = (await guarded(() => call.call<{ skill: UserSkillRecord }>("skills.update", { id: skillId, skill: input }))).skill;
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") invalid();
      record = (await guarded(() => call.call<{ skill: UserSkillRecord }>("skills.setEnabled", { id: skillId, enabled: body.enabled, level: "global" }))).skill;
    }
    if (!record) invalid();
    await changed();
    return { skill: publicSkill(record as UserSkillRecord) };
  }
  async function deleteSkill(skillId: string) {
    const result = await host().call<{ ok: boolean }>("skills.remove", { id: id(skillId), level: "global" });
    if (!result.ok) throw new LanError(404, "NOT_FOUND");
    await changed();
    return { ok: true };
  }

  // ---------- subagents ----------
  async function subagents() {
    const call = host();
    const [list, disabled] = await Promise.all([
      call.call<{ subagents: UserSubagentRecord[] }>("agents.list"),
      call.call<{ disabled: string[] }>("agents.disabledBuiltins").catch(() => ({ disabled: [] as string[] })),
    ]);
    const off = new Set(disabled.disabled ?? []);
    return {
      subagents: (list.subagents ?? []).map(publicSubagent),
      builtins: (deps.builtinSubagents?.() ?? []).map(({ name, description }) => ({ name, description, enabled: !off.has(name) })),
      tools: SUBAGENT_ASSIGNABLE_TOOLS,
      defaultTools: DEFAULT_SUBAGENT_TOOLS,
      thinkingLevels: SUBAGENT_THINKING_LEVELS,
    };
  }
  async function readSubagent(subagentId: string) {
    const result = await host().call<{ subagent: UserSubagentRecord | null; body: string | null }>("agents.read", { id: id(subagentId) });
    if (!result.subagent) throw new LanError(404, "NOT_FOUND");
    return { subagent: publicSubagent(result.subagent), body: result.body ?? "" };
  }
  function subagentInput(body: Record<string, unknown>, creating: boolean) {
    const name = line(body.name, MAX_NAME);
    const description = line(body.description, MAX_DESCRIPTION);
    const content = document(body.body);
    if (creating && (!name || !description || content === undefined)) invalid();
    const input: Record<string, unknown> = {
      ...(name ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(content !== undefined ? { body: content } : {}),
    };
    if (body.tools !== undefined || body.inheritTools !== undefined) {
      const tools = body.tools ?? [];
      if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== "string" || !(SUBAGENT_ASSIGNABLE_TOOLS as readonly string[]).includes(tool))) invalid();
      if (body.inheritTools !== undefined && typeof body.inheritTools !== "boolean") invalid();
      const unique = [...new Set(tools as string[])];
      if (!unique.length && body.inheritTools !== true) invalid();
      input.tools = body.inheritTools === true ? [SUBAGENT_INHERIT_TOKEN, ...unique] : unique;
    }
    if (body.model !== undefined) {
      const model = line(body.model, 401) ?? "";
      if (model && !PIN.test(model)) invalid();
      input.model = model;
    }
    if (body.thinkingLevel !== undefined) {
      if (body.thinkingLevel !== "" && !(SUBAGENT_THINKING_LEVELS as readonly unknown[]).includes(body.thinkingLevel)) invalid();
      input.thinkingLevel = body.thinkingLevel;
    }
    if (body.maxTokens !== undefined) {
      const cap = body.maxTokens === null || body.maxTokens === "" ? 0 : Number(body.maxTokens);
      if (!Number.isSafeInteger(cap) || cap < 0 || cap > MAX_TOKENS_CAP) invalid();
      input.maxTokens = cap;
    }
    return input;
  }
  async function createSubagent(body: Record<string, unknown>) {
    const subagent = { ...subagentInput(body, true), enabled: true };
    const result = await guarded(() => host().call<{ subagent: UserSubagentRecord }>("agents.create", { subagent }));
    await changed();
    return { subagent: publicSubagent(result.subagent) };
  }
  async function updateSubagent(subagentId: string, body: Record<string, unknown>) {
    id(subagentId);
    const call = host();
    let record: UserSubagentRecord | undefined;
    const input = subagentInput(body, false);
    if (Object.keys(input).length) {
      record = (await guarded(() => call.call<{ subagent: UserSubagentRecord }>("agents.update", { id: subagentId, subagent: input }))).subagent;
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") invalid();
      record = (await guarded(() => call.call<{ subagent: UserSubagentRecord }>("agents.setEnabled", { id: subagentId, enabled: body.enabled }))).subagent;
    }
    if (!record) invalid();
    await changed();
    return { subagent: publicSubagent(record as UserSubagentRecord) };
  }
  async function deleteSubagent(subagentId: string) {
    const result = await host().call<{ ok: boolean }>("agents.remove", { id: id(subagentId) });
    if (!result.ok) throw new LanError(404, "NOT_FOUND");
    await changed();
    return { ok: true };
  }
  async function setBuiltin(name: string, body: Record<string, unknown>) {
    if (typeof body.enabled !== "boolean") invalid();
    if (!(deps.builtinSubagents?.() ?? []).some((builtin) => builtin.name === name)) throw new LanError(404, "NOT_FOUND");
    await host().call("agents.setBuiltinEnabled", { id: name, enabled: body.enabled });
    await changed();
    return { name, enabled: body.enabled };
  }

  return {
    /** `parts` is the path after `/v1/settings/`, decoded. Undefined: not an agent route. */
    async handle(method: string, parts: string[], body: Record<string, unknown>): Promise<unknown> {
      const [resource, first, second] = parts;
      if (resource === "skills") {
        if (method === "GET") return first ? readSkill(first) : skills();
        if (!first) return createSkill(body);
        if (second === "delete") return deleteSkill(first);
        if (!second) return updateSkill(first, body);
      }
      if (resource === "subagents") {
        if (method === "GET") return first ? readSubagent(first) : subagents();
        if (!first) return createSubagent(body);
        if (first === "builtins" && second) return setBuiltin(second, body);
        if (second === "delete") return deleteSubagent(first);
        if (!second) return updateSubagent(first, body);
      }
      return undefined;
    },
  };
}

export type LanAgentSettings = ReturnType<typeof createLanAgentSettings>;
