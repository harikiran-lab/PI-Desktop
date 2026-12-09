import { once } from "node:events";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { forwardRacpUpgrade } from "./racp-forward.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function listen(server: { listen(port: number, host: string, cb: () => void): unknown; address(): unknown; close(cb: () => void): unknown }) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return (server.address() as AddressInfo).port;
}

describe("forwardRacpUpgrade", () => {
  it("replays the upgrade request to the loopback listener and splices both directions", async () => {
    const received: string[] = [];
    const sockets: Socket[] = [];
    const upstream = createTcpServer((socket) => {
      sockets.push(socket);
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        if (buffer.includes("\r\n\r\n") && !received.length) {
          const [head, rest] = buffer.split("\r\n\r\n");
          received.push(head!);
          socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
          if (rest) socket.write(`echo:${rest}`);
        } else if (received.length && !buffer.endsWith("\r\n\r\n")) {
          socket.write(`echo:${chunk}`);
        }
      });
    });
    closers.push(async () => { for (const socket of sockets) socket.destroy(); });
    const upstreamPort = await listen(upstream);
    const front = createServer();
    front.on("upgrade", forwardRacpUpgrade(upstreamPort, () => undefined));
    const frontPort = await listen(front);

    const req = httpRequest({
      host: "127.0.0.1", port: frontPort, path: "/v1/racp/ws",
      headers: { Host: "localhost:8080", Connection: "Upgrade", Upgrade: "websocket", Authorization: "Bearer ppt1.fixture", "Sec-WebSocket-Protocol": "racp.v1" },
    });
    req.end();
    const [response, socket] = (await once(req, "upgrade")) as [IncomingMessage, Socket];
    expect(response.statusCode).toBe(101);
    socket.setEncoding("utf8");
    socket.write("frame");
    const [echo] = await once(socket, "data");
    expect(echo).toBe("echo:frame");
    expect(received[0]).toMatch(/^GET \/v1\/racp\/ws HTTP\/1\.1\r\n/);
    expect(received[0]).toContain("Authorization: Bearer ppt1.fixture");
    expect(received[0]).toContain("Host: localhost:8080");
    const closed = once(socket, "close");
    for (const peer of sockets) peer.destroy();
    await closed;
  });

  it("drops the client when the loopback listener is gone", async () => {
    const probe = createTcpServer();
    const deadPort = await listen(probe);
    await closers.pop()!();
    const front = createServer();
    const warnings: string[] = [];
    front.on("upgrade", forwardRacpUpgrade(deadPort, (_level, message) => { warnings.push(message); }));
    const frontPort = await listen(front);
    const req = httpRequest({ host: "127.0.0.1", port: frontPort, path: "/v1/racp/ws", headers: { Connection: "Upgrade", Upgrade: "websocket" } });
    req.end();
    const [error] = await once(req, "error");
    expect((error as NodeJS.ErrnoException).code).toBe("ECONNRESET");
    expect(warnings).toEqual(["racp forward failed"]);
  });
});
