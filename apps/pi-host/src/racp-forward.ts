import type { IncomingMessage } from "node:http";
import { connect, type Socket } from "node:net";

/**
 * Splice an already-admitted RACP-WS upgrade from the WebUI listener onto
 * the loopback RACP listener. The original request line and headers are
 * replayed unchanged (Node has already rejected CR/LF in them), so the RACP
 * listener still authenticates the bearer token and subprotocol itself; to
 * it the peer is this process on loopback.
 */
export function forwardRacpUpgrade(port: number, log: (level: "warn", message: string, data?: Record<string, unknown>) => void) {
  return (request: IncomingMessage, socket: Socket, head: Buffer): void => {
    const upstream = connect({ host: "127.0.0.1", port });
    let done = false;
    const close = () => {
      if (done) return;
      done = true;
      socket.destroy();
      upstream.destroy();
    };
    upstream.once("error", (error) => {
      log("warn", "racp forward failed", { error: error.message });
      close();
    });
    socket.once("error", close);
    upstream.once("close", close);
    socket.once("close", close);
    upstream.once("connect", () => {
      const lines = [`${request.method ?? "GET"} ${request.url ?? "/"} HTTP/1.1`];
      for (let i = 0; i + 1 < request.rawHeaders.length; i += 2) lines.push(`${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}`);
      upstream.setNoDelay(true);
      socket.setNoDelay(true);
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
  };
}
