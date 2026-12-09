// LAN WebUI Settings: the user's skills and subagents on a headless Host.
// Loaded by settings.js only when `/v1/settings` reports `agents`. Plain DOM
// only: every value is set with textContent or .value.
"use strict";

(() => {
  const STRINGS = {
    en: {
      skills: "Skills",
      skillsHint: "Instructions the agent loads when a task matches the description. Stored on this Host in ~/.agents/skills.",
      noSkills: "No skills yet.",
      addSkill: "Add skill",
      skillName: "Name",
      skillDescription: "When to use it",
      skillDescriptionHint: "The agent reads this to decide when the skill applies.",
      skillBody: "Instructions",
      deleteSkill: "Delete skill",
      deleteSkillConfirm: "Delete the skill {name}?",
      subagents: "Subagents",
      subagentsHint: "Helpers the agent can hand a task to. Stored on this Host in ~/.agents/subagents.",
      noSubagents: "No subagents of your own yet.",
      builtinSubagents: "Included",
      addSubagent: "Add subagent",
      subagentName: "Name",
      subagentNameHint: "The handle the agent uses; letters, numbers and dashes.",
      subagentDescription: "When to use it",
      subagentBody: "Instructions",
      tools: "Tools",
      toolsHint: "What the subagent may use. Bash, Edit and Write can change files.",
      inheritTools: "Also use this conversation's tools",
      inheritToolsDesc: "Adds the parent conversation's tools, except delegation and mode tools.",
      model: "Model",
      modelInherit: "Same as the conversation",
      thinkingLevel: "Reasoning",
      thinkingInherit: "Model default",
      maxTokens: "Max output tokens",
      maxTokensHint: "Leave empty to follow the model.",
      deleteSubagent: "Delete subagent",
      deleteSubagentConfirm: "Delete the subagent {name}?",
      enabled: "Enabled",
      save: "Save",
      saved: "Saved",
      off: "Off",
    },
    "zh-CN": {
      skills: "技能",
      skillsHint: "任务符合描述时智能体加载的说明。保存在此主机的 ~/.agents/skills。",
      noSkills: "还没有技能。",
      addSkill: "添加技能",
      skillName: "名称",
      skillDescription: "使用时机",
      skillDescriptionHint: "智能体根据这段描述判断何时使用该技能。",
      skillBody: "说明",
      deleteSkill: "删除技能",
      deleteSkillConfirm: "删除技能 {name}？",
      subagents: "子智能体",
      subagentsHint: "智能体可以把任务交给的助手。保存在此主机的 ~/.agents/subagents。",
      noSubagents: "还没有自定义子智能体。",
      builtinSubagents: "内置",
      addSubagent: "添加子智能体",
      subagentName: "名称",
      subagentNameHint: "智能体调用时使用的名称：字母、数字和连字符。",
      subagentDescription: "使用时机",
      subagentBody: "说明",
      tools: "工具",
      toolsHint: "子智能体可以使用的工具。Bash、Edit 和 Write 会修改文件。",
      inheritTools: "同时使用当前对话的工具",
      inheritToolsDesc: "加入父对话的工具，委派和模式工具除外。",
      model: "模型",
      modelInherit: "与对话相同",
      thinkingLevel: "推理",
      thinkingInherit: "模型默认",
      maxTokens: "最大输出 token",
      maxTokensHint: "留空则跟随模型。",
      deleteSubagent: "删除子智能体",
      deleteSubagentConfirm: "删除子智能体 {name}？",
      enabled: "启用",
      save: "保存",
      saved: "已保存",
      off: "已关闭",
    },
  };

  /** kit: { deps, el, icon, field, select, toggle, group, navRow, fail } from settings.js. */
  window.createLanAgentPages = (kit) => {
    const { deps, el, icon, field, select, toggle, group, navRow, fail } = kit;
    const strings = { ...STRINGS.en, ...(STRINGS[deps.lang] || {}) };
    const t = (key, values) => String(strings[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ""));
    const enc = encodeURIComponent;
    const input = (id, value, extra = {}) => {
      const node = el("input", { id, class: "input", autocomplete: "off", spellcheck: "false", ...extra });
      node.value = value ?? "";
      return node;
    };
    const area = (id, value, rows = "12") => {
      const node = el("textarea", { id, class: "instructions", rows, spellcheck: "false" });
      node.value = value ?? "";
      return node;
    };
    const switchRow = (hash, iconName, title, meta, enabled, onToggle) => {
      const row = navRow(hash, iconName, title, enabled ? meta : [t("off"), meta].filter(Boolean).join(" · "));
      const box = el("input", { type: "checkbox", role: "switch", class: "switch", "aria-label": `${t("enabled")} ${title}` });
      box.checked = enabled;
      box.addEventListener("change", () => onToggle(box.checked, box));
      row.append(el("span", { class: "row-switch" }, box));
      return row;
    };
    const flip = (path) => async (enabled, box) => {
      try {
        await deps.api("POST", path, { enabled });
      } catch (error) {
        box.checked = !enabled;
        fail(error);
      }
    };
    const deleteButton = (label, confirm, path, back) => el("button", {
      type: "button", class: "danger", "aria-haspopup": "dialog",
      onclick: (event) => deps.openSheet(confirm, [{
        icon: "close", label, danger: true,
        run: async () => {
          try {
            await deps.api("POST", path, {});
            deps.replace(back);
          } catch (error) {
            fail(error);
          }
        },
      }], event.currentTarget),
    }, el("span", { text: label }));
    const submitting = (form, button, run) => form.addEventListener("submit", async (event) => {
      event.preventDefault();
      button.disabled = true;
      try {
        await run();
      } catch (error) {
        fail(error);
      } finally {
        button.disabled = false;
      }
    });
    const addButton = (hash, label) => el("div", { class: "settings-actions" }, el("button", {
      type: "button", class: "primary", onclick: () => deps.go(hash),
    }, [icon("plus", "sm"), el("span", { text: label })]));

    // ---------- skills ----------
    async function renderSkills() {
      const data = await deps.api("GET", "/v1/settings/skills");
      const rows = data.skills.map((skill) => switchRow(`#/settings/skills/${enc(skill.id)}`, "pencil", skill.name, skill.description,
        skill.enabled, flip(`/v1/settings/skills/${enc(skill.id)}`)));
      return [
        "settings:skills",
        deps.header({ title: t("skills"), backTo: "#/settings", large: true }),
        el("p", { class: "hint settings-lead", text: t("skillsHint") }),
        rows.length ? el("ul", { class: "list" }, rows) : el("p", { class: "hint settings-lead", text: t("noSkills") }),
        addButton("#/settings/skills/new", t("addSkill")),
      ];
    }

    async function renderSkill(id) {
      const creating = id === "new";
      const data = creating ? { skill: null, body: "" } : await deps.api("GET", `/v1/settings/skills/${enc(id)}`);
      const skill = data.skill;
      const name = input("skill-name", skill?.name, { maxlength: "120", required: true });
      const description = input("skill-description", skill?.description, { maxlength: "400" });
      const body = area("skill-body", data.body);
      body.required = true;
      const save = el("button", { type: "submit", class: "primary", text: creating ? t("addSkill") : t("save") });
      const form = el("form", { class: "settings-form" }, [
        field("skill-name", t("skillName"), name),
        field("skill-description", t("skillDescription"), description, t("skillDescriptionHint")),
        field("skill-body", t("skillBody"), body),
        el("div", { class: "settings-actions" }, save),
      ]);
      submitting(form, save, async () => {
        const payload = { name: name.value.trim(), description: description.value.trim(), body: body.value };
        if (creating) {
          const created = await deps.api("POST", "/v1/settings/skills", payload);
          deps.notify(t("saved"));
          deps.replace(`#/settings/skills/${enc(created.skill.id)}`);
          return;
        }
        await deps.api("POST", `/v1/settings/skills/${enc(skill.id)}`, payload);
        deps.notify(t("saved"));
      });
      return [
        `settings:skill:${id}`,
        deps.header({ title: creating ? t("addSkill") : skill.name, backTo: "#/settings/skills", large: true }),
        form,
        creating ? null : group("", [deleteButton(t("deleteSkill"), t("deleteSkillConfirm", { name: skill.name }), `/v1/settings/skills/${enc(skill.id)}/delete`, "#/settings/skills")]),
      ];
    }

    // ---------- subagents ----------
    async function renderSubagents() {
      const data = await deps.api("GET", "/v1/settings/subagents");
      const own = data.subagents.map((agent) => switchRow(`#/settings/subagents/${enc(agent.id)}`, "tool", agent.name, agent.description,
        agent.enabled, flip(`/v1/settings/subagents/${enc(agent.id)}`)));
      const builtins = data.builtins.map((agent) => {
        const box = el("input", { type: "checkbox", role: "switch", class: "switch", "aria-label": `${t("enabled")} ${agent.name}` });
        box.checked = agent.enabled;
        box.addEventListener("change", () => flip(`/v1/settings/subagents/builtins/${enc(agent.name)}`)(box.checked, box));
        return el("label", { class: "switch-row" }, [
          el("span", { class: "switch-text" }, [el("span", { class: "switch-title", text: agent.name }), el("span", { class: "field-hint", text: agent.description })]),
          box,
        ]);
      });
      return [
        "settings:subagents",
        deps.header({ title: t("subagents"), backTo: "#/settings", large: true }),
        el("p", { class: "hint settings-lead", text: t("subagentsHint") }),
        own.length ? el("ul", { class: "list" }, own) : el("p", { class: "hint settings-lead", text: t("noSubagents") }),
        addButton("#/settings/subagents/new", t("addSubagent")),
        builtins.length ? group(t("builtinSubagents"), builtins) : null,
      ];
    }

    async function renderSubagent(id) {
      const creating = id === "new";
      const [catalog, providers, data] = await Promise.all([
        deps.api("GET", "/v1/settings/subagents"),
        deps.api("GET", "/v1/settings/providers"),
        creating ? Promise.resolve({ subagent: null, body: "" }) : deps.api("GET", `/v1/settings/subagents/${enc(id)}`),
      ]);
      const agent = data.subagent;
      const name = input("subagent-name", agent?.name, { maxlength: "120", required: true, autocapitalize: "off", "aria-describedby": "subagent-name-hint" });
      const description = input("subagent-description", agent?.description, { maxlength: "400", required: true });
      const body = area("subagent-body", data.body);
      body.required = true;
      const granted = new Set(agent ? agent.tools : catalog.defaultTools);
      const toolBoxes = catalog.tools.map((tool) => {
        const box = el("input", { type: "checkbox", value: tool, id: `subagent-tool-${tool}` });
        box.checked = granted.has(tool);
        return el("label", { class: "check-row", for: `subagent-tool-${tool}` }, [box, el("span", { text: tool })]);
      });
      let inherit = Boolean(agent?.inheritTools);
      const inheritRow = toggle("subagent-inherit", t("inheritTools"), t("inheritToolsDesc"), inherit, (checked) => {
        inherit = checked;
      });
      const pins = providers.providers.filter((row) => row.enabled).flatMap((row) => row.models.map((model) => [
        `${row.id}/${model.id}`, `${row.name} · ${model.alias || model.id}`,
      ]));
      const pinned = agent?.model || "";
      if (pinned && !pins.some(([value]) => value === pinned)) pins.push([pinned, pinned]);
      const model = select("subagent-model", [["", t("modelInherit")], ...pins], pinned);
      const thinking = select("subagent-thinking", [["", t("thinkingInherit")], ...catalog.thinkingLevels.map((level) => [level, level])], agent?.thinkingLevel || "");
      const maxTokens = input("subagent-max", agent?.maxTokens ? String(agent.maxTokens) : "", { inputmode: "numeric", "aria-describedby": "subagent-max-hint" });
      const save = el("button", { type: "submit", class: "primary", text: creating ? t("addSubagent") : t("save") });
      const form = el("form", { class: "settings-form" }, [
        field("subagent-name", t("subagentName"), name, t("subagentNameHint")),
        field("subagent-description", t("subagentDescription"), description),
        field("subagent-body", t("subagentBody"), body),
        el("fieldset", { class: "field" }, [
          el("legend", { class: "field-label", text: t("tools") }),
          el("p", { class: "field-hint", text: t("toolsHint") }),
          el("div", { class: "tool-grid" }, toolBoxes),
          inheritRow,
        ]),
        field("subagent-model", t("model"), model),
        field("subagent-thinking", t("thinkingLevel"), thinking),
        field("subagent-max", t("maxTokens"), maxTokens, t("maxTokensHint")),
        el("div", { class: "settings-actions" }, save),
      ]);
      submitting(form, save, async () => {
        const payload = {
          name: name.value.trim(),
          description: description.value.trim(),
          body: body.value,
          tools: toolBoxes.map((row) => row.querySelector("input")).filter((box) => box.checked).map((box) => box.value),
          inheritTools: inherit,
          model: model.value,
          thinkingLevel: thinking.value,
          maxTokens: maxTokens.value.trim() ? Number(maxTokens.value.trim()) : null,
        };
        if (creating) {
          const created = await deps.api("POST", "/v1/settings/subagents", payload);
          deps.notify(t("saved"));
          deps.replace(`#/settings/subagents/${enc(created.subagent.id)}`);
          return;
        }
        await deps.api("POST", `/v1/settings/subagents/${enc(agent.id)}`, payload);
        deps.notify(t("saved"));
      });
      return [
        `settings:subagent:${id}`,
        deps.header({ title: creating ? t("addSubagent") : agent.name, backTo: "#/settings/subagents", large: true }),
        form,
        creating ? null : group("", [deleteButton(t("deleteSubagent"), t("deleteSubagentConfirm", { name: agent.name }), `/v1/settings/subagents/${enc(agent.id)}/delete`, "#/settings/subagents")]),
      ];
    }

    return {
      titles: { skills: t("skills"), subagents: t("subagents") },
      /** Resolve the page parts for `#/settings/{skills|subagents}[/id]`. */
      render(section, id) {
        if (section === "skills") return id ? renderSkill(id) : renderSkills();
        return id ? renderSubagent(id) : renderSubagents();
      },
    };
  };
})();
