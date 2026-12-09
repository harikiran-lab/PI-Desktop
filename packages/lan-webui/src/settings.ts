import {
  RACP_WS_PATH,
  APP_VERSION,
  COMMAND_SHELL_IDS,
  HEADER_VALUE_ALLOWED,
  NAMED_ENDPOINT_PRESETS,
  PERMISSION_MODES,
  type CommandShellCatalog,
  type ModelBinding,
  type ProviderPublic,
} from "@pi-desktop/shared";
import { LanError } from "./ports.js";
import { createLanAgentSettings, type LanAgentSettingsDeps } from "./settings-agents.js";
import type { LanHost } from "./workspace.js";

/**
 * How the browser reached the listener, as the edge decided it:
 * `secure` through an https trusted origin, `loopback` on this machine's
 * loopback name, `plain` for any other plain-HTTP address. A typed API key is
 * accepted only over `secure` or `loopback` (see the headless WebUI ADR).
 */
export type LanTransport = "secure" | "loopback" | "plain";

export type LanSettingsRequest = {
  method: "GET" | "POST";
  path: string;
  body: Record<string, unknown>;
  transport: LanTransport;
};

export type LanSettingsHandler = {
  handle(request: LanSettingsRequest): Promise<unknown>;
};

/** Host-side operations a settings host supplies besides host-core RPC. */
export type LanSettingsDeps = {
  getHost(): LanHost | null;
  /** The global AGENTS.md the agent reads for every session. */
  instructions: { read(): Promise<{ path: string; content: string }>; write(content: string): Promise<void> };
  /** Called after any provider or default-model change, so cached launches refresh. */
  providersChanged?(providerId?: string): Promise<void> | void;
  version?: string;
  /**
   * Mint a single-use RACP pairing token for Desktop Remote Hosts. Absent:
   * the Host does not accept Remote Hosts through this listener.
   */
  remotePairing?(): Promise<{ token: string; expiresAt: string }>;
  /** Skills and subagents (`/v1/settings/skills`, `/v1/settings/subagents`). Absent: not offered. */
  agents?: Pick<LanAgentSettingsDeps, "builtinSubagents">;
};

const MAX_MODELS = 64;
const MAX_INSTRUCTIONS = 256 * 1024;
const MAX_KEY = 16 * 1024;
const BUILTIN_MODES = ["agent", "plan", "goal"] as const;
const GLOBAL_PERMISSION_MODES = PERMISSION_MODES.filter((mode) => mode !== "inherit");
const CUSTOM_API_STYLES = ["chat_completions", "responses", "anthropic_messages"] as const;
const RESERVED_HEADERS = new Set(["authorization", "proxy-authorization", "x-api-key", "api-key", "x-goog-api-key", "cookie", "set-cookie", "host", "content-type", "content-length", "connection", "transfer-encoding", "te", "trailer", "upgrade", "keep-alive"]);
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const REASONING_LEVELS = ["off", "low", "medium", "high"] as const;

/**
 * Agent behavior fields the browser may read and write. Each one is honored by
 * host-core or the headless launch path. Renderer-only preferences, and
 * switches whose runner lives in Electron main (background continuation,
 * cache warming, scheduled runs), are not listed here.
 */
const GENERAL_FIELDS = {
  defaultMode: (value: unknown) => typeof value === "string" && (BUILTIN_MODES as readonly string[]).includes(value),
  defaultPermissionMode: (value: unknown) => typeof value === "string" && (GLOBAL_PERMISSION_MODES as readonly string[]).includes(value),
  defaultCommandShell: (value: unknown) => typeof value === "string" && (COMMAND_SHELL_IDS as readonly string[]).includes(value),
  infiniteProviderRetry: (value: unknown) => typeof value === "boolean",
  codemodeEnabled: (value: unknown) => typeof value === "boolean",
} as const;
type GeneralField = keyof typeof GENERAL_FIELDS;

const invalid = (): never => {
  throw new LanError(400, "INVALID_ARGUMENT");
};
const text = (value: unknown, max = 256): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max && !/[\x00-\x1f\x7f]/.test(trimmed) ? trimmed : undefined;
};
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const tokenCount = (value: unknown, fallback: number): number => {
  if (value === undefined || value === null || value === "") return fallback;
  const number = typeof value === "string" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 || number > 100_000_000) invalid();
  return number as number;
};

/** An http(s) endpoint with no credentials, query or fragment. */
function endpoint(value: unknown): string {
  const raw = text(value, 2048) ?? invalid();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalid();
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) invalid();
  return raw.replace(/\/+$/, "");
}

function apiKey(value: unknown, transport: LanTransport): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (transport === "plain") throw new LanError(403, "INSECURE_TRANSPORT");
  if (typeof value !== "string" || value.length > MAX_KEY || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value)) invalid();
  return value as string;
}

function headers(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  const input = record(value) ?? invalid();
  if (Object.keys(input).length > 32) invalid();
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [name, header] of Object.entries(input)) {
    const lower = name.toLowerCase();
    if (!/^[0-9A-Za-z][0-9A-Za-z-]{0,255}$/.test(name) || RESERVED_HEADERS.has(lower) || seen.has(lower)
      || typeof header !== "string" || new TextEncoder().encode(header).length > 4096 || !HEADER_VALUE_ALLOWED.test(header)) invalid();
    seen.add(lower);
    out[name] = header as string;
  }
  return out;
}

/**
 * Browser model rows: an id plus optional limits and a reasoning switch. A
 * row the browser did not change keeps every stored field, so capability
 * choices made in Desktop survive an edit made here.
 */
function models(value: unknown, existing: readonly ModelBinding[] = []): ModelBinding[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_MODELS) invalid();
  const seen = new Set<string>();
  return (value as unknown[]).map((entry) => {
    const row = record(entry) ?? invalid();
    const id = text(row.id) ?? invalid();
    if (seen.has(id.toLowerCase())) invalid();
    seen.add(id.toLowerCase());
    const stored = existing.find((model) => model.id.toLowerCase() === id.toLowerCase());
    const reasoning = row.reasoning === undefined ? undefined : row.reasoning === true ? true : row.reasoning === false ? false : invalid();
    const alias = row.alias === undefined || row.alias === "" ? undefined : text(row.alias, 60) ?? invalid();
    const base: ModelBinding = stored ? { ...stored } : {
      id, contextWindow: DEFAULT_CONTEXT_WINDOW, contextWindowSource: "user", maxTokens: DEFAULT_MAX_TOKENS, maxTokensSource: "user",
      thinkingLevels: [], defaultThinkingLevel: null,
    };
    if (row.contextWindow !== undefined) Object.assign(base, { contextWindow: tokenCount(row.contextWindow, DEFAULT_CONTEXT_WINDOW), contextWindowSource: "user" });
    if (row.maxTokens !== undefined) Object.assign(base, { maxTokens: tokenCount(row.maxTokens, DEFAULT_MAX_TOKENS), maxTokensSource: "user" });
    if (reasoning === true && base.thinkingLevels.length === 0) Object.assign(base, { thinkingLevels: [...REASONING_LEVELS], defaultThinkingLevel: "medium" });
    if (reasoning === false) Object.assign(base, { thinkingLevels: [], defaultThinkingLevel: null });
    if (alias !== undefined) base.alias = alias;
    else if (row.alias === "") delete base.alias;
    return base;
  });
}

/** The provider fields a browser sees. Secrets and header values never leave the host. */
function publicProvider(provider: ProviderPublic) {
  return {
    id: provider.id,
    name: provider.name,
    vendorKey: provider.vendorKey,
    baseUrl: provider.baseUrl ?? "",
    apiStyle: provider.apiStyle ?? "",
    authKind: provider.authKind,
    enabled: provider.enabled,
    hasKey: provider.hasSecret,
    signedInAccount: provider.hasOauth ? provider.oauthAccountLabel ?? "" : null,
    pluginOwned: Boolean(provider.ownerPluginId),
    headerNames: Object.keys(provider.headers ?? {}),
    models: provider.models.map((model) => ({
      id: model.id,
      alias: model.alias ?? "",
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      reasoning: model.thinkingLevels.length > 0,
    })),
  };
}

const presets = () => NAMED_ENDPOINT_PRESETS.map(({ id, name, baseUrl, apiStyle, vendorKey }) => ({ id, name, baseUrl, apiStyle, vendorKey }));

/**
 * The browser Settings API. Every route runs behind the edge's pairing, Origin
 * and CSRF checks; this module adds field-level validation, keeps credentials
 * write-only and refuses a typed key over plain HTTP to a non-loopback name.
 */
export function createLanSettings(deps: LanSettingsDeps): LanSettingsHandler {
  const host = (): LanHost => {
    const current = deps.getHost();
    if (!current) throw new LanError(503, "HOST_UNAVAILABLE");
    return current;
  };
  const changed = async (providerId?: string) => {
    await deps.providersChanged?.(providerId);
  };

  async function listProviders() {
    const result = await host().call<{ providers: ProviderPublic[] }>("providers.list", { includeDisabled: true });
    return result.providers ?? [];
  }
  async function provider(id: string): Promise<ProviderPublic> {
    const result = await host().call<{ provider: ProviderPublic | null }>("providers.get", { id });
    if (!result.provider) throw new LanError(404, "NOT_FOUND");
    return result.provider;
  }
  async function editable(id: string): Promise<ProviderPublic> {
    const row = await provider(id);
    // A plugin refreshes its rows on every load; a vendor login is renewed on Desktop.
    if (row.ownerPluginId) throw new LanError(409, "PLUGIN_OWNED");
    return row;
  }

  const agents = deps.agents ? createLanAgentSettings({
    getHost: deps.getHost,
    ...deps.agents,
    // A skill or subagent change alters the next launch, like a provider change.
    changed: () => deps.providersChanged?.(),
  }) : null;

  async function overview(transport: LanTransport) {
    const call = host();
    const [settings, shells] = await Promise.all([
      call.call<Record<string, unknown>>("settings.get"),
      call.call<CommandShellCatalog>("commandShells.list").catch(() => null),
    ]);
    const general = Object.fromEntries((Object.keys(GENERAL_FIELDS) as GeneralField[]).map((key) => [key, settings[key] ?? null]));
    return {
      transport,
      version: deps.version ?? APP_VERSION,
      general,
      defaultModel: { providerId: settings.defaultProviderId ?? null, modelId: settings.defaultModelId ?? null },
      shells: shells?.choices.map(({ id, label, available, isDefault }) => ({ id, label, available, isDefault })) ?? [],
      modes: BUILTIN_MODES,
      permissionModes: GLOBAL_PERMISSION_MODES,
      remoteHosts: { available: Boolean(deps.remotePairing), path: RACP_WS_PATH },
      agents: Boolean(agents),
    };
  }

  /** The token is a bearer credential: never minted for, or shown over, plain HTTP. */
  async function remotePairing(transport: LanTransport) {
    if (!deps.remotePairing) throw new LanError(404, "NOT_FOUND");
    if (transport === "plain") throw new LanError(403, "INSECURE_TRANSPORT");
    const issued = await deps.remotePairing();
    return { token: issued.token, expiresAt: issued.expiresAt, path: RACP_WS_PATH };
  }

  async function providers() {
    const [rows, settings] = await Promise.all([listProviders(), host().call<Record<string, unknown>>("settings.get")]);
    return {
      providers: rows.map(publicProvider),
      presets: presets(),
      apiStyles: CUSTOM_API_STYLES,
      defaultModel: { providerId: settings.defaultProviderId ?? null, modelId: settings.defaultModelId ?? null },
    };
  }

  async function createProvider(body: Record<string, unknown>, transport: LanTransport) {
    const presetId = text(body.preset) ?? "custom";
    const preset = NAMED_ENDPOINT_PRESETS.find((candidate) => candidate.id === presetId);
    if (!preset && presetId !== "custom") invalid();
    const baseUrl = body.baseUrl === undefined && preset ? preset.baseUrl : endpoint(body.baseUrl);
    const apiStyle = preset && body.apiStyle === undefined ? preset.apiStyle
      : (CUSTOM_API_STYLES as readonly string[]).includes(String(body.apiStyle)) ? String(body.apiStyle) : invalid();
    const noKey = presetId === "custom" && body.noKey === true;
    const secretValue = noKey ? undefined : apiKey(body.apiKey, transport) ?? invalid();
    const rows = models(body.models);
    const created = await host().call<{ provider: ProviderPublic }>("providers.create", {
      name: text(body.name, 80) ?? preset?.name ?? invalid(),
      vendorKey: preset?.vendorKey ?? "custom",
      type: "openai_compatible",
      protocol: "openai_compatible",
      baseUrl,
      authKind: noKey ? "none" : "api_key_and_base_url",
      apiStyle,
      models: rows,
      defaultModelId: rows[0]!.id,
      ...(secretValue ? { secretValue } : {}),
      ...(body.headers !== undefined ? { headers: headers(body.headers) } : {}),
    });
    await adoptDefaultIfMissing(created.provider);
    await changed(created.provider.id);
    return { provider: publicProvider(created.provider) };
  }

  /** The first usable provider becomes the default, as the Desktop first-run guide does. */
  async function adoptDefaultIfMissing(row: ProviderPublic) {
    const settings = await host().call<Record<string, unknown>>("settings.get");
    const current = typeof settings.defaultProviderId === "string" ? settings.defaultProviderId : "";
    if (current && (await listProviders()).some((entry) => entry.id === current && entry.enabled)) return;
    await host().call("settings.set", { defaultProviderId: row.id, defaultModelId: row.models[0]?.id ?? "" });
  }

  async function updateProvider(id: string, body: Record<string, unknown>) {
    const row = await editable(id);
    const patch: Record<string, unknown> = { id };
    if (body.name !== undefined) patch.name = text(body.name, 80) ?? invalid();
    if (body.baseUrl !== undefined) patch.baseUrl = endpoint(body.baseUrl);
    if (body.apiStyle !== undefined) patch.apiStyle = (CUSTOM_API_STYLES as readonly string[]).includes(String(body.apiStyle)) ? body.apiStyle : invalid();
    if (body.enabled !== undefined) patch.enabled = typeof body.enabled === "boolean" ? body.enabled : invalid();
    if (body.headers !== undefined) patch.headers = headers(body.headers);
    if (body.models !== undefined) {
      const rows = models(body.models, row.models);
      patch.models = rows;
      patch.defaultModelId = rows[0]!.id;
    }
    if (Object.keys(patch).length === 1) invalid();
    const result = await host().call<{ provider: ProviderPublic | null }>("providers.update", patch);
    await repairDefault();
    await changed(id);
    return { provider: result.provider ? publicProvider(result.provider) : null };
  }

  async function setKey(id: string, body: Record<string, unknown>, transport: LanTransport) {
    const row = await provider(id);
    if (row.hasOauth) throw new LanError(409, "SIGNED_IN_ACCOUNT");
    const secretValue = apiKey(body.apiKey, transport) ?? invalid();
    // A plugin-declared row takes its credential through the dedicated path only.
    const result = row.ownerPluginId
      ? await host().call<{ provider: ProviderPublic | null }>("providers.setSecret", { id, secretValue })
      : await host().call<{ provider: ProviderPublic | null }>("providers.update", { id, secretValue });
    await changed(id);
    return { provider: result.provider ? publicProvider(result.provider) : null };
  }

  async function deleteProvider(id: string) {
    await editable(id);
    await host().call("providers.delete", { id });
    await repairDefault();
    await changed(id);
    return { ok: true };
  }

  /** Keep the default pointing at an enabled provider and one of its models. */
  async function repairDefault() {
    const [rows, settings] = await Promise.all([listProviders(), host().call<Record<string, unknown>>("settings.get")]);
    const current = rows.find((row) => row.id === settings.defaultProviderId && row.enabled);
    if (current && current.models.some((model) => model.id === settings.defaultModelId)) return;
    const next = current ?? rows.find((row) => row.enabled && row.models.length > 0);
    if (!next) return;
    await host().call("settings.set", { defaultProviderId: next.id, defaultModelId: next.models[0]?.id ?? "" });
  }

  async function setDefaultModel(body: Record<string, unknown>) {
    const providerId = text(body.providerId) ?? invalid();
    const modelId = text(body.modelId) ?? invalid();
    const row = await provider(providerId);
    if (!row.enabled || !row.models.some((model) => model.id === modelId)) invalid();
    await host().call("settings.set", { defaultProviderId: providerId, defaultModelId: modelId });
    await changed();
    return { ok: true };
  }

  async function testProvider(id: string) {
    await provider(id);
    const result = await host().call<{ ok: boolean; message?: string }>("providers.testConnection", { id });
    return { ok: result.ok === true };
  }

  async function saveGeneral(body: Record<string, unknown>) {
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body)) {
      const check = GENERAL_FIELDS[key as GeneralField];
      if (!check || !check(value)) invalid();
      patch[key] = value;
    }
    if (!Object.keys(patch).length) invalid();
    await host().call("settings.set", patch);
    return { ok: true };
  }

  async function saveInstructions(body: Record<string, unknown>) {
    if (typeof body.content !== "string" || body.content.length > MAX_INSTRUCTIONS) invalid();
    await deps.instructions.write(body.content as string);
    return { ok: true };
  }

  return {
    async handle({ method, path, body, transport }) {
      const [, , resource, id, action] = path.split("/").filter(Boolean).map(decodeURIComponent); // ["v1","settings",...]
      if (agents && (resource === "skills" || resource === "subagents")) {
        const value = await agents.handle(method, [resource, id, action].filter((part): part is string => part !== undefined), body);
        if (value !== undefined) return value;
        throw new LanError(404, "NOT_FOUND");
      }
      if (method === "GET") {
        if (!resource) return overview(transport);
        if (resource === "providers" && !id) return providers();
        if (resource === "instructions" && !id) {
          const file = await deps.instructions.read();
          return { content: file.content };
        }
      } else {
        if (resource === "general" && !id) return saveGeneral(body);
        if (resource === "default-model" && !id) return setDefaultModel(body);
        if (resource === "instructions" && !id) return saveInstructions(body);
        if (resource === "providers" && !id) return createProvider(body, transport);
        if (resource === "providers" && id && !action) return updateProvider(id, body);
        if (resource === "providers" && id && action === "key") return setKey(id, body, transport);
        if (resource === "providers" && id && action === "delete") return deleteProvider(id);
        if (resource === "providers" && id && action === "test") return testProvider(id);
        if (resource === "remote-pairing" && !id) return remotePairing(transport);
      }
      throw new LanError(404, "NOT_FOUND");
    },
  };
}
