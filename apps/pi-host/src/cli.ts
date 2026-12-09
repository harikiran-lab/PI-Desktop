#!/usr/bin/env node
import { parseArgs, resolveConfig } from "./config.js";

/**
 * `pi-host [--data-dir <dir>] [--port <n>] [--pair] [--host-core <bin>] [--sidecar <entry>]`
 *
 * stdout carries exactly the lines a bootstrap script parses:
 *   PI_HOST_READY {"hostId":..,"port":..,"version":..}
 *   PI_HOST_PAIRING_TOKEN {"token":..,"expiresAt":..}   (with --pair)
 * Everything else is structured stderr.
 */
async function main(): Promise<void> {
  if (process.argv[2] === "provider-import") {
    const { runProviderImport } = await import("./provider-import.js");
    process.exitCode = await runProviderImport(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === "webui-code") {
    const { requestWebUiCode } = await import("./admin-socket.js");
    const { homedir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const rest = parseArgs(process.argv.slice(3));
    const dataDir = resolve(String(rest["data-dir"] ?? process.env.PI_DESKTOP_DATA_DIR ?? join(homedir(), ".pi-desktop")));
    try {
      const pairing = await requestWebUiCode(dataDir);
      process.stdout.write(`PI_HOST_WEBUI_PAIRING_CODE ${JSON.stringify(pairing)}\n`);
    } catch (error) {
      process.stdout.write(`PI_HOST_FAILED ${JSON.stringify({ code: (error as { code?: string }).code ?? "ADMIN_UNAVAILABLE" })}\n`);
      process.exitCode = 1;
    }
    return;
  }
  if (process.argv[2] === "remote-pair") {
    const { requestRemotePairing } = await import("./admin-socket.js");
    const { homedir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const rest = parseArgs(process.argv.slice(3));
    const dataDir = resolve(String(rest["data-dir"] ?? process.env.PI_DESKTOP_DATA_DIR ?? join(homedir(), ".pi-desktop")));
    try {
      const pairing = await requestRemotePairing(dataDir);
      process.stdout.write(`PI_HOST_PAIRING_TOKEN ${JSON.stringify(pairing)}\n`);
    } catch (error) {
      process.stdout.write(`PI_HOST_FAILED ${JSON.stringify({ code: (error as { code?: string }).code ?? "ADMIN_UNAVAILABLE" })}\n`);
      process.exitCode = 1;
    }
    return;
  }
  const args = parseArgs(process.argv.slice(2));
  if (args.help === true) {
    process.stdout.write(
      [
        "pi-host — headless PI Agent Host (RACP-WS on loopback)",
        "  provider-import          import selected providers from SSH stdin",
        "  webui-code [--data-dir]  print a fresh LAN WebUI pairing code from the running Host",
        "  remote-pair [--data-dir] print a single-use pairing token for Desktop Remote Hosts",
        "",
        "  --data-dir <dir>          host data directory (default ~/.pi-desktop)",
        "  --port <n>                loopback port (default 0 = pick free)",
        "  --host <addr>             bind address; loopback only",
        "  --pair                    print a single-use pairing token at start",
        "  --pairing-lifetime-ms <n> pairing token lifetime (default 600000)",
        "  --host-core <path>        pi-desktop-host-core binary",
        "  --sidecar <path>          agent sidecar entry",
        "  --browse-root <dir>       folder-picker root (default home)",
        "  --log-level <level>       info | warn | error",
        "  --webui                   serve the LAN WebUI (pairing code required)",
        "  --webui-host <addr>       WebUI bind address (default 127.0.0.1)",
        "  --webui-port <n>          WebUI port (default 8080)",
        "  --webui-origin <list>     extra browser origins by DNS name, comma-separated (reverse proxy, hostname)",
        "  --webui-settings off      hide the browser Settings pages (providers, agent behavior)",
        "  --webui-remote-hosts off  refuse Desktop Remote Hosts on the WebUI port",
        "  --webui-auth <mode>       pairing (default), password, or off (behind an SSO proxy only)",
        "  --webui-username <name>   sign-in name; the password comes from PI_HOST_WEBUI_PASSWORD",
        "  --webui-password-file <f> read the sign-in password from a file (Docker secret)",
        "  --project <list>          project folders to register, comma-separated",
        "  --projects-root <dir>     register each direct subfolder as a project",
        "",
      ].join("\n"),
    );
    return;
  }
  const config = resolveConfig(args);
  const { startPiHost } = await import("./app.js");
  const app = await startPiHost(config);
  process.stdout.write(`PI_HOST_READY ${JSON.stringify({ hostId: app.hostId, host: app.address.host, port: app.address.port, version: (await import("@pi-desktop/shared")).APP_VERSION })}\n`);
  if (app.webui) {
    process.stdout.write(`PI_HOST_WEBUI_READY ${JSON.stringify({ origin: app.webui.origin, host: app.webui.address.host, port: app.webui.address.port, auth: app.webui.authMode })}\n`);
  }
  if (app.webui?.authMode === "pairing") {
    const issued = app.webui.issueCode();
    process.stdout.write(`PI_HOST_WEBUI_PAIRING_CODE ${JSON.stringify({ code: issued.value, expiresAt: new Date(issued.expiresAt).toISOString() })}\n`);
  }
  if (config.pair) {
    const pairing = await app.issuePairingToken(config.pairingLifetimeMs);
    process.stdout.write(`PI_HOST_PAIRING_TOKEN ${JSON.stringify(pairing)}\n`);
  }
  const stop = (signal: string) => {
    app.log("info", "signal received", { signal });
    void app.stop().finally(() => process.exit(0));
  };
  process.once("SIGINT", () => stop("SIGINT"));
  process.once("SIGTERM", () => stop("SIGTERM"));
  process.on("unhandledRejection", (reason) => {
    app.log("error", "unhandled rejection", { error: reason instanceof Error ? reason.stack ?? reason.message : String(reason) });
  });
  process.on("uncaughtException", (error) => {
    app.log("error", "uncaught exception", { error: error.stack ?? error.message });
  });
}

main().catch((error) => {
  const code = (error as { errorCode?: string })?.errorCode ?? "INTERNAL";
  process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), level: "error", channel: "pi-host", message: "pi-host failed to start", data: { code, error: error instanceof Error ? error.message : String(error) } })}\n`);
  process.stdout.write(`PI_HOST_FAILED ${JSON.stringify({ code })}\n`);
  process.exit(1);
});
