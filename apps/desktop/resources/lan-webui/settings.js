// LAN WebUI Settings: providers and models, agent behavior, global
// instructions. Served and loaded only when the Host offers the Settings API
// (`/v1/me` carries `settings`), which the headless pi-host does and Desktop
// does not. Plain DOM only: every value is set with textContent or .value.
"use strict";

(() => {
  const { el, icon, copyText } = window.LanKit;

  const STRINGS = {
    en: {
      settings: "Settings",
      providers: "Providers & models",
      providersHint: "AI services this Host uses. API keys are stored on the Host and never shown again.",
      behavior: "Agent behavior",
      instructions: "Global instructions",
      instructionsHint: "Added to every conversation on this Host (AGENTS.md).",
      about: "About",
      version: "Version",
      addProvider: "Add provider",
      editProvider: "Edit provider",
      noProviders: "No providers yet. Add one to start a conversation.",
      defaultModel: "Default model",
      defaultModelHint: "New conversations start with this model.",
      service: "Service",
      custom: "Custom endpoint (OpenAI or Anthropic compatible)",
      name: "Name",
      baseUrl: "Base URL",
      apiStyle: "API style",
      apiStyle_chat_completions: "Chat Completions",
      apiStyle_responses: "Responses",
      apiStyle_anthropic_messages: "Anthropic Messages",
      apiKey: "API key",
      apiKeySaved: "A key is saved. Type a new one to replace it.",
      apiKeyPlain: "Keys can only be entered over HTTPS or from this machine (localhost). Open the page through an HTTPS address, or use a providers file.",
      noKey: "This endpoint needs no API key",
      models: "Models",
      modelsHint: "The first model is this provider's default.",
      modelId: "Model ID",
      contextWindow: "Context window",
      maxTokens: "Max output",
      reasoning: "Reasoning",
      addModel: "Add model",
      removeModel: "Remove {name}",
      enabled: "Enabled",
      save: "Save",
      saved: "Saved",
      saving: "Saving…",
      delete: "Delete provider",
      deleteConfirm: "Delete {name}? Conversations using it need another model.",
      test: "Check configuration",
      testOk: "The provider is configured.",
      testFailed: "The provider is missing its API key.",
      pluginOwned: "Managed by a plugin. Only its API key can be changed here.",
      signedIn: "Signed in with a vendor account on Desktop.",
      keyMissing: "No key",
      disabled: "Off",
      default: "Default",
      modelsCount: "{count} models",
      modelsOne: "1 model",
      defaultMode: "Default mode",
      mode_agent: "Agent",
      mode_plan: "Plan",
      mode_goal: "Goal",
      permissionMode: "Default permissions",
      permissionModeHint: "Browser turns stay capped by this Host's remote permission ceiling.",
      permission_ask: "Ask before changes",
      "permission_accept-edits": "Accept edits",
      permission_auto: "Auto",
      shell: "Command shell",
      shellUnavailable: "{name} (not installed)",
      shellDefault: "System default",
      infiniteProviderRetry: "Keep retrying provider errors",
      infiniteProviderRetryDesc: "Retry network and rate-limit failures until they succeed, instead of ten attempts.",
      codemodeEnabled: "Code mode",
      codemodeEnabledDesc: "Offer the sandboxed code tool in Agent mode.",
      desktopOnly: "Not available on a headless Host",
      desktopOnlyHint: "These Desktop settings control the Desktop machine itself: voice dictation, keep awake and screen sleep, window and tray options, macOS window translucency, and remote SSH hosts.",
      notYet: "Coming to the headless Host",
      notYetHint: "MCP servers, custom modes, configuration sync, network, background-job continuation, prompt cache warming and scheduled runs are still managed on Desktop. The skills Desktop itself ships (plugin development, image generation, inline visualization) rely on Desktop features.",
      skills: "Skills",
      subagents: "Subagents",
      connection: "Connection",
      transport_secure: "HTTPS",
      transport_loopback: "This machine (localhost)",
      transport_plain: "Plain HTTP on the network",
      remote: "Connect PI Desktop",
      remoteHint: "Pair the PI Desktop app with this Host. Its projects and conversations then appear in Desktop under Remote Hosts.",
      remotePlain: "Desktop can only connect over HTTPS or an SSH tunnel, because its access token must not cross the network in plain text. Open this page through your HTTPS address, or run `ssh -L 8080:localhost:8080 <server>` and open http://localhost:8080.",
      remoteOff: "This Host does not accept Remote Hosts on this port.",
      remoteCreate: "Create pairing token",
      remoteAddress: "Host address",
      remoteToken: "Pairing token",
      remoteSteps: "In PI Desktop open Settings, then Remote Hosts, choose Add host, and paste the address and token. The token works once and expires at {time}.",
      remoteTunnelNote: "Desktop must reach this same address. Through an SSH tunnel, run Desktop on the machine that holds the tunnel.",
      copy: "Copy",
      copied: "Copied",
    },
    "zh-CN": {
      settings: "设置",
      providers: "服务与模型",
      providersHint: "此主机使用的 AI 服务。API 密钥保存在主机上，之后不会再显示。",
      behavior: "智能体行为",
      instructions: "全局指令",
      instructionsHint: "附加到此主机上的每个对话（AGENTS.md）。",
      about: "关于",
      version: "版本",
      addProvider: "添加服务",
      editProvider: "编辑服务",
      noProviders: "还没有服务。添加一个即可开始对话。",
      defaultModel: "默认模型",
      defaultModelHint: "新对话使用此模型。",
      service: "服务",
      custom: "自定义端点（兼容 OpenAI 或 Anthropic）",
      name: "名称",
      baseUrl: "Base URL",
      apiStyle: "API 格式",
      apiStyle_chat_completions: "Chat Completions",
      apiStyle_responses: "Responses",
      apiStyle_anthropic_messages: "Anthropic Messages",
      apiKey: "API 密钥",
      apiKeySaved: "已保存密钥。输入新密钥即可替换。",
      apiKeyPlain: "只能通过 HTTPS 或在本机（localhost）输入密钥。请通过 HTTPS 地址打开此页面，或使用 providers 文件。",
      noKey: "此端点不需要 API 密钥",
      models: "模型",
      modelsHint: "第一个模型是此服务的默认模型。",
      modelId: "模型 ID",
      contextWindow: "上下文窗口",
      maxTokens: "最大输出",
      reasoning: "推理",
      addModel: "添加模型",
      removeModel: "移除 {name}",
      enabled: "启用",
      save: "保存",
      saved: "已保存",
      saving: "正在保存…",
      delete: "删除服务",
      deleteConfirm: "删除 {name}？使用它的对话需要换一个模型。",
      test: "检查配置",
      testOk: "服务已配置。",
      testFailed: "服务缺少 API 密钥。",
      pluginOwned: "由插件管理。这里只能修改它的 API 密钥。",
      signedIn: "已在桌面端用账户登录。",
      keyMissing: "无密钥",
      disabled: "已关闭",
      default: "默认",
      modelsCount: "{count} 个模型",
      modelsOne: "1 个模型",
      defaultMode: "默认模式",
      mode_agent: "Agent",
      mode_plan: "Plan",
      mode_goal: "Goal",
      permissionMode: "默认权限",
      permissionModeHint: "浏览器发起的轮次仍受此主机远程权限上限的约束。",
      permission_ask: "修改前询问",
      "permission_accept-edits": "接受编辑",
      permission_auto: "自动",
      shell: "命令 Shell",
      shellUnavailable: "{name}（未安装）",
      shellDefault: "系统默认",
      infiniteProviderRetry: "持续重试服务错误",
      infiniteProviderRetryDesc: "网络和限流错误会一直重试直到成功，而不是最多十次。",
      codemodeEnabled: "代码模式",
      codemodeEnabledDesc: "在 Agent 模式中提供沙箱代码工具。",
      desktopOnly: "无界面主机不提供",
      desktopOnlyHint: "这些桌面端设置控制桌面电脑本身：语音输入、保持唤醒与屏幕休眠、窗口和托盘选项、macOS 窗口透明效果以及远程 SSH 主机。",
      notYet: "即将支持无界面主机",
      notYetHint: "MCP 服务器、自定义模式、配置同步、网络、后台任务续接、提示缓存预热和定时运行暂时仍在桌面端管理。桌面端自带的技能（插件开发、图像生成、内联可视化）依赖桌面端功能。",
      skills: "技能",
      subagents: "子智能体",
      connection: "连接",
      transport_secure: "HTTPS",
      transport_loopback: "本机（localhost）",
      transport_plain: "局域网明文 HTTP",
      remote: "连接 PI Desktop",
      remoteHint: "将 PI Desktop 应用与此主机配对。之后它的项目和对话会出现在桌面端的“远程主机”中。",
      remotePlain: "桌面端只能通过 HTTPS 或 SSH 隧道连接，因为它的访问令牌不能以明文经过网络。请通过 HTTPS 地址打开此页面，或运行 `ssh -L 8080:localhost:8080 <server>` 后打开 http://localhost:8080。",
      remoteOff: "此主机未在该端口上接受远程主机连接。",
      remoteCreate: "创建配对令牌",
      remoteAddress: "主机地址",
      remoteToken: "配对令牌",
      remoteSteps: "在 PI Desktop 中打开设置 → 远程主机 → 添加主机，粘贴地址和令牌。令牌只能使用一次，于 {time} 过期。",
      remoteTunnelNote: "桌面端必须能访问同一地址。使用 SSH 隧道时，请在建立隧道的电脑上运行桌面端。",
      copy: "复制",
      copied: "已复制",
    },
  };
  const BEHAVIOR_SWITCHES = ["infiniteProviderRetry", "codemodeEnabled"];

  /**
   * deps: {
   *   lang, api(method, path, body), header({ title, backTo, large }),
   *   show(view, ...nodes), go(hash), notify(message), errorText(code),
   *   openSheet(title, actions, opener), transport(): "secure" | "loopback" | "plain",
   * }
   */
  window.createLanSettings = (deps) => {
    const strings = { ...STRINGS.en, ...(STRINGS[deps.lang] || {}) };
    const t = (key, values) => String(strings[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ""));
    const enc = encodeURIComponent;
    const fail = (error) => deps.notify(deps.errorText(error?.code || "FAILED"));

    const field = (id, label, control, hint) => el("div", { class: "field" }, [
      el("label", { class: "field-label", for: id, text: label }),
      control,
      hint ? el("p", { class: "field-hint", id: `${id}-hint`, text: hint }) : null,
    ]);
    const select = (id, options, value, onchange) => {
      const node = el("select", { id, class: "select" }, options.map(([optionValue, label, disabled]) => {
        const option = el("option", { value: optionValue, text: label, disabled: Boolean(disabled) });
        if (optionValue === value) option.selected = true;
        return option;
      }));
      if (onchange) node.addEventListener("change", () => onchange(node.value));
      return node;
    };
    const toggle = (id, label, description, checked, onchange) => {
      const input = el("input", { id, type: "checkbox", role: "switch", class: "switch" });
      input.checked = checked;
      input.addEventListener("change", () => onchange(input.checked, input));
      return el("label", { class: "switch-row", for: id }, [
        el("span", { class: "switch-text" }, [el("span", { class: "switch-title", text: label }), description ? el("span", { class: "field-hint", text: description }) : null]),
        input,
      ]);
    };
    const group = (title, children, hint) => el("section", { class: "settings-group" }, [
      title ? el("h2", { class: "section-label", text: title }) : null,
      hint ? el("p", { class: "hint", text: hint }) : null,
      ...children,
    ]);
    const navRow = (hash, iconName, title, meta) => el("li", { class: "row" }, el("button", {
      type: "button", class: "row-main", onclick: () => deps.go(hash),
    }, [
      el("span", { class: "row-icon" }, icon(iconName)),
      el("span", { class: "row-text" }, [
        el("span", { class: "row-head" }, el("span", { class: "row-title", text: title })),
        meta ? el("span", { class: "row-meta" }, el("span", { text: meta })) : null,
      ]),
      icon("chevron", "sm"),
    ]));

    // ---------- index ----------
    async function renderIndex() {
      const overview = await deps.api("GET", "/v1/settings");
      return [
        "settings",
        deps.header({ title: t("settings"), backTo: "#/", large: true }),
        el("ul", { class: "list" }, [
          navRow("#/settings/providers", "pair", t("providers")),
          navRow("#/settings/behavior", "tool", t("behavior")),
          navRow("#/settings/instructions", "pencil", t("instructions")),
          overview.agents ? navRow("#/settings/skills", "pencil", t("skills")) : null,
          overview.agents ? navRow("#/settings/subagents", "tool", t("subagents")) : null,
          overview.remoteHosts?.available ? navRow("#/settings/remote", "laptop", t("remote")) : null,
          navRow("#/settings/about", "laptop", t("about"), `${t("version")} ${overview.version}`),
        ]),
      ];
    }

    // ---------- providers ----------
    const host = (url) => {
      try {
        return new URL(url).host;
      } catch {
        return url;
      }
    };
    async function renderProviders() {
      const data = await deps.api("GET", "/v1/settings/providers");
      const current = data.defaultModel;
      const choices = data.providers.filter((row) => row.enabled).flatMap((row) => row.models.map((model) => [
        `${row.id}\n${model.id}`, `${row.name} · ${model.alias || model.id}`,
      ]));
      const defaultValue = current.providerId && current.modelId ? `${current.providerId}\n${current.modelId}` : "";
      const defaultPicker = choices.length
        ? field("default-model", t("defaultModel"), select("default-model", defaultValue ? choices : [["", "—"], ...choices], defaultValue, async (value) => {
          const [providerId, modelId] = value.split("\n");
          try {
            await deps.api("POST", "/v1/settings/default-model", { providerId, modelId });
            deps.notify(t("saved"));
          } catch (error) {
            fail(error);
          }
        }), t("defaultModelHint"))
        : null;
      const rows = data.providers.map((row) => {
        const status = [
          row.id === current.providerId ? t("default") : null,
          !row.enabled ? t("disabled") : null,
          !row.hasKey && row.authKind !== "none" ? t("keyMissing") : null,
        ].filter(Boolean).join(" · ");
        return navRow(`#/settings/providers/${enc(row.id)}`, "chat", row.name,
          [host(row.baseUrl), row.models.length === 1 ? t("modelsOne") : t("modelsCount", { count: row.models.length }), status].filter(Boolean).join(" · "));
      });
      return [
        "settings:providers",
        deps.header({ title: t("providers"), backTo: "#/settings", large: true }),
        el("p", { class: "hint settings-lead", text: t("providersHint") }),
        defaultPicker ? group("", [defaultPicker]) : null,
        rows.length ? el("ul", { class: "list" }, rows) : el("p", { class: "hint settings-lead", text: t("noProviders") }),
        el("div", { class: "settings-actions" }, el("button", {
          type: "button", class: "primary", onclick: () => deps.go("#/settings/providers/new"),
        }, [icon("plus", "sm"), el("span", { text: t("addProvider") })])),
      ];
    }

    function modelEditor(initial) {
      const list = el("div", { class: "model-list" });
      const add = (model = {}) => {
        const id = el("input", { class: "model-id", value: model.id || "", placeholder: t("modelId"), "aria-label": t("modelId"), autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
        const context = el("input", { class: "model-num", inputmode: "numeric", value: model.contextWindow ? String(model.contextWindow) : "", placeholder: "128000", "aria-label": t("contextWindow") });
        const max = el("input", { class: "model-num", inputmode: "numeric", value: model.maxTokens ? String(model.maxTokens) : "", placeholder: "16384", "aria-label": t("maxTokens") });
        const reasoning = el("input", { type: "checkbox", "aria-label": t("reasoning") });
        reasoning.checked = Boolean(model.reasoning);
        const line = el("div", { class: "model-row" }, [
          id,
          el("div", { class: "model-limits" }, [
            el("label", { class: "model-limit" }, [el("span", { text: t("contextWindow") }), context]),
            el("label", { class: "model-limit" }, [el("span", { text: t("maxTokens") }), max]),
            el("label", { class: "model-check" }, [reasoning, el("span", { text: t("reasoning") })]),
            el("button", {
              type: "button", class: "icon-btn", "aria-label": t("removeModel", { name: model.id || t("modelId") }),
              onclick: () => line.remove(),
            }, icon("close", "sm")),
          ]),
        ]);
        line.read = () => {
          const value = id.value.trim();
          if (!value) return null;
          return {
            id: value,
            ...(context.value.trim() ? { contextWindow: Number(context.value.trim()) } : {}),
            ...(max.value.trim() ? { maxTokens: Number(max.value.trim()) } : {}),
            reasoning: reasoning.checked,
          };
        };
        list.append(line);
        return id;
      };
      for (const model of initial) add(model);
      if (!initial.length) add();
      return {
        node: el("div", {}, [list, el("button", { type: "button", class: "secondary small", onclick: () => add().focus() }, [icon("plus", "sm"), el("span", { text: t("addModel") })])]),
        read: () => [...list.children].map((line) => line.read()).filter(Boolean),
      };
    }

    async function renderProvider(id) {
      const data = await deps.api("GET", "/v1/settings/providers");
      const creating = id === "new";
      const row = creating ? null : data.providers.find((entry) => entry.id === id);
      if (!creating && !row) throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" });
      const plain = deps.transport() === "plain";
      const presetFor = (value) => data.presets.find((preset) => preset.id === value);

      const service = select("provider-service", [...data.presets.map((preset) => [preset.id, preset.name]), ["custom", t("custom")]], creating ? data.presets[0]?.id ?? "custom" : "");
      const name = el("input", { id: "provider-name", maxlength: "80", autocomplete: "off", value: row?.name ?? "" });
      const baseUrl = el("input", { id: "provider-url", type: "url", inputmode: "url", autocomplete: "off", autocapitalize: "off", spellcheck: "false", value: row?.baseUrl ?? "" });
      const apiStyle = select("provider-style", data.apiStyles.map((style) => [style, t(`apiStyle_${style}`)]), row?.apiStyle && data.apiStyles.includes(row.apiStyle) ? row.apiStyle : "chat_completions");
      const key = el("input", {
        id: "provider-key", type: "password", autocomplete: "new-password", spellcheck: "false", disabled: plain,
        placeholder: row?.hasKey ? "••••••••" : "", "aria-describedby": "provider-key-hint",
      });
      const noKey = el("input", { id: "provider-nokey", type: "checkbox" });
      noKey.checked = row?.authKind === "none";
      const enabled = el("input", { id: "provider-enabled", type: "checkbox", role: "switch", class: "switch" });
      enabled.checked = row?.enabled ?? true;
      const models = modelEditor(row?.models ?? []);
      const status = el("p", { class: "field-hint", role: "status" });

      const customFields = el("div", { class: "settings-form-part" }, [
        field("provider-url", t("baseUrl"), baseUrl),
        field("provider-style", t("apiStyle"), apiStyle),
        el("label", { class: "check-row", for: "provider-nokey" }, [noKey, el("span", { text: t("noKey") })]),
      ]);
      const syncService = () => {
        const preset = presetFor(service.value);
        const isCustom = creating ? service.value === "custom" : row.vendorKey === "custom";
        customFields.hidden = !isCustom;
        if (creating && preset && (!name.value || data.presets.some((candidate) => candidate.name === name.value))) name.value = preset.name;
        key.closest(".field").hidden = isCustom && noKey.checked;
      };
      service.addEventListener("change", syncService);
      noKey.addEventListener("change", syncService);

      const save = el("button", { type: "submit", class: "primary", text: t("save") });
      const form = el("form", { class: "settings-form" }, [
        creating ? field("provider-service", t("service"), service) : null,
        field("provider-name", t("name"), name),
        creating || row.vendorKey === "custom" ? customFields : null,
        row?.signedInAccount !== null && row ? el("p", { class: "hint", text: t("signedIn") }) : field("provider-key", t("apiKey"), key, plain ? t("apiKeyPlain") : row?.hasKey ? t("apiKeySaved") : ""),
        el("div", { class: "field" }, [el("span", { class: "field-label", text: t("models") }), models.node, el("p", { class: "field-hint", text: t("modelsHint") })]),
        creating ? null : el("label", { class: "switch-row", for: "provider-enabled" }, [el("span", { class: "switch-title", text: t("enabled") }), enabled]),
        el("div", { class: "settings-actions" }, [save, status]),
      ]);
      syncService();

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (save.disabled) return;
        save.disabled = true;
        status.textContent = t("saving");
        try {
          const isCustom = creating ? service.value === "custom" : row.vendorKey === "custom";
          if (creating) {
            const preset = presetFor(service.value);
            const created = await deps.api("POST", "/v1/settings/providers", {
              preset: service.value,
              name: name.value.trim() || preset?.name || "",
              ...(isCustom ? { baseUrl: baseUrl.value.trim(), apiStyle: apiStyle.value, noKey: noKey.checked } : {}),
              ...(key.value ? { apiKey: key.value } : {}),
              models: models.read(),
            });
            key.value = "";
            deps.notify(t("saved"));
            deps.replace(`#/settings/providers/${enc(created.provider.id)}`);
            return;
          }
          await deps.api("POST", `/v1/settings/providers/${enc(row.id)}`, {
            name: name.value.trim(),
            ...(isCustom ? { baseUrl: baseUrl.value.trim(), apiStyle: apiStyle.value } : {}),
            enabled: enabled.checked,
            models: models.read(),
          });
          if (key.value) {
            await deps.api("POST", `/v1/settings/providers/${enc(row.id)}/key`, { apiKey: key.value });
            key.value = "";
          }
          status.textContent = t("saved");
          deps.notify(t("saved"));
        } catch (error) {
          status.textContent = "";
          fail(error);
        } finally {
          save.disabled = false;
        }
      });
      if (row?.pluginOwned) {
        for (const control of form.querySelectorAll("input:not(#provider-key), select, .model-list button, .secondary")) control.disabled = true;
      }

      const extras = creating ? [] : [
        group("", [
          el("button", {
            type: "button", class: "secondary", onclick: async () => {
              try {
                const result = await deps.api("POST", `/v1/settings/providers/${enc(row.id)}/test`, {});
                deps.notify(result.ok ? t("testOk") : t("testFailed"));
              } catch (error) {
                fail(error);
              }
            },
          }, el("span", { text: t("test") })),
          row.pluginOwned ? null : el("button", {
            type: "button", class: "danger", "aria-haspopup": "dialog",
            onclick: (event) => deps.openSheet(t("deleteConfirm", { name: row.name }), [{
              icon: "close", label: t("delete"), danger: true,
              run: async () => {
                try {
                  await deps.api("POST", `/v1/settings/providers/${enc(row.id)}/delete`, {});
                  deps.replace("#/settings/providers");
                } catch (error) {
                  fail(error);
                }
              },
            }], event.currentTarget),
          }, el("span", { text: t("delete") })),
        ]),
      ];
      return [
        `settings:provider:${id}`,
        deps.header({ title: creating ? t("addProvider") : row.name, backTo: "#/settings/providers", large: true }),
        row?.pluginOwned ? el("p", { class: "hint settings-lead", text: t("pluginOwned") }) : null,
        form,
        ...extras,
      ];
    }

    // ---------- behavior ----------
    async function renderBehavior() {
      const overview = await deps.api("GET", "/v1/settings");
      const general = overview.general;
      const save = async (patch, revert) => {
        try {
          await deps.api("POST", "/v1/settings/general", patch);
          Object.assign(general, patch);
        } catch (error) {
          revert?.();
          fail(error);
        }
      };
      const shells = overview.shells.length
        ? field("behavior-shell", t("shell"), select("behavior-shell", overview.shells.map((shell) => [
          shell.id, shell.available ? shell.label : t("shellUnavailable", { name: shell.label }), !shell.available,
        ]), general.defaultCommandShell ?? overview.shells.find((shell) => shell.isDefault)?.id ?? "", (value) => save({ defaultCommandShell: value })))
        : null;
      return [
        "settings:behavior",
        deps.header({ title: t("behavior"), backTo: "#/settings", large: true }),
        group("", [
          field("behavior-mode", t("defaultMode"), select("behavior-mode", overview.modes.map((mode) => [mode, t(`mode_${mode}`)]), general.defaultMode ?? "agent", (value) => save({ defaultMode: value }))),
          field("behavior-permission", t("permissionMode"), select("behavior-permission", overview.permissionModes.map((mode) => [mode, t(`permission_${mode}`)]), general.defaultPermissionMode ?? "ask", (value) => save({ defaultPermissionMode: value })), t("permissionModeHint")),
          shells,
        ]),
        group("", BEHAVIOR_SWITCHES.map((key) => toggle(`behavior-${key}`, t(key), t(`${key}Desc`),
          general[key] === true,
          (checked, input) => save({ [key]: checked }, () => (input.checked = !checked))))),
      ];
    }

    // ---------- instructions ----------
    async function renderInstructions() {
      const data = await deps.api("GET", "/v1/settings/instructions");
      const area = el("textarea", { id: "instructions-text", class: "instructions", rows: "14", spellcheck: "false", "aria-describedby": "instructions-text-hint" });
      area.value = data.content;
      const save = el("button", { type: "submit", class: "primary", text: t("save") });
      const form = el("form", { class: "settings-form" }, [
        field("instructions-text", t("instructions"), area, t("instructionsHint")),
        el("div", { class: "settings-actions" }, save),
      ]);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        save.disabled = true;
        try {
          await deps.api("POST", "/v1/settings/instructions", { content: area.value });
          deps.notify(t("saved"));
        } catch (error) {
          fail(error);
        } finally {
          save.disabled = false;
        }
      });
      return ["settings:instructions", deps.header({ title: t("instructions"), backTo: "#/settings", large: true }), form];
    }

    // ---------- connect Desktop (Remote Hosts) ----------
    async function renderRemote() {
      const overview = await deps.api("GET", "/v1/settings");
      const header = deps.header({ title: t("remote"), backTo: "#/settings", large: true });
      if (!overview.remoteHosts?.available) return ["settings:remote", header, group("", [], t("remoteOff"))];
      if (overview.transport === "plain") return ["settings:remote", header, group("", [el("p", { class: "hint", text: t("remotePlain") })], t("remoteHint"))];
      const copyField = (id, label, value) => {
        const input = el("input", { id, class: "input", readonly: true, spellcheck: "false" });
        input.value = value;
        const button = el("button", { type: "button", class: "secondary", "aria-label": `${t("copy")} ${label}` }, [icon("copy", "sm"), el("span", { text: t("copy") })]);
        button.addEventListener("click", async () => {
          if (await copyText(value)) deps.notify(t("copied"));
        });
        return field(id, label, el("div", { class: "copy-field" }, [input, button]));
      };
      const result = el("div", { class: "settings-form-part" });
      const create = el("button", { type: "button", class: "primary", text: t("remoteCreate") });
      create.addEventListener("click", async () => {
        create.disabled = true;
        try {
          const issued = await deps.api("POST", "/v1/settings/remote-pairing", {});
          const url = `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${issued.path}`;
          const time = new Date(issued.expiresAt).toLocaleTimeString(deps.lang, { hour: "2-digit", minute: "2-digit" });
          result.replaceChildren(
            copyField("remote-address", t("remoteAddress"), url),
            copyField("remote-token", t("remoteToken"), issued.token),
            el("p", { class: "field-hint", text: t("remoteSteps", { time }) }),
            location.protocol === "https:" ? null : el("p", { class: "field-hint", text: t("remoteTunnelNote") }),
          );
        } catch (error) {
          fail(error);
        } finally {
          create.disabled = false;
        }
      });
      return ["settings:remote", header, group("", [el("div", { class: "settings-actions" }, create), result], t("remoteHint"))];
    }

    // ---------- about ----------
    async function renderAbout() {
      const overview = await deps.api("GET", "/v1/settings");
      const line = (label, value) => el("div", { class: "about-line" }, [el("span", { class: "field-label", text: label }), el("span", { text: value })]);
      return [
        "settings:about",
        deps.header({ title: t("about"), backTo: "#/settings", large: true }),
        group("", [line(t("version"), overview.version), line(t("connection"), t(`transport_${overview.transport}`))]),
        group(t("notYet"), [], t("notYetHint")),
        group(t("desktopOnly"), [], t("desktopOnlyHint")),
      ];
    }

    // Skills and subagents live in their own script, loaded on first use.
    let agentPagesLoad = null;
    function agentPages() {
      agentPagesLoad ??= new Promise((resolve, reject) => {
        const build = () => window.createLanAgentPages({ deps, el, icon, field, select, toggle, group, navRow, fail });
        if (window.createLanAgentPages) return resolve(build());
        const script = el("script", { src: "/settings-agents.js" });
        script.addEventListener("load", () => resolve(build()));
        script.addEventListener("error", () => {
          agentPagesLoad = null;
          reject(Object.assign(new Error("settings-agents.js failed to load"), { code: "FAILED" }));
        });
        document.head.append(script);
      });
      return agentPagesLoad;
    }

    return {
      title: () => t("settings"),
      /** Render `#/settings[/section[/id]]`; resolves to the show() result, or undefined when stale. */
      async render(token, section, id, isCurrent) {
        const parts = section === "providers" && id ? await renderProvider(id)
          : section === "providers" ? await renderProviders()
          : section === "behavior" ? await renderBehavior()
          : section === "instructions" ? await renderInstructions()
          : section === "about" ? await renderAbout()
          : section === "remote" ? await renderRemote()
          : section === "skills" || section === "subagents" ? await (await agentPages()).render(section, id)
          : await renderIndex();
        if (!isCurrent(token)) return undefined;
        const [view, ...nodes] = parts;
        return deps.show(view, ...nodes);
      },
    };
  };
})();
