import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";

import type { HostLogger } from "./logger.js";

type HostCaller = { call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> };

/** Directories to register: explicit roots plus the visible direct children of `projectsRoot`. */
export async function projectCandidates(projects: readonly string[], projectsRoot: string | null): Promise<string[]> {
  const found = [...projects];
  if (projectsRoot) {
    const entries = await readdir(projectsRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) found.push(join(projectsRoot, entry.name));
    }
  }
  return found;
}

/**
 * Register project roots with host-core so the WebUI lists them. `projects.create`
 * is idempotent per canonical path; an unreadable entry is logged and skipped,
 * never fatal, because the WebUI stays usable for temporary conversations.
 */
export async function registerProjects(host: HostCaller, paths: readonly string[], log: HostLogger): Promise<number> {
  let registered = 0;
  for (const path of paths) {
    try {
      const real = await realpath(path);
      if (!(await stat(real)).isDirectory()) throw new Error("not a directory");
      await host.call("projects.create", { path: real });
      registered += 1;
    } catch (error) {
      log("warn", "project registration skipped", { error: error instanceof Error ? error.message : String(error) });
    }
  }
  return registered;
}
