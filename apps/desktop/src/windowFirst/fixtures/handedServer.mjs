/**
 * A small server that takes its connections from the shell, through the real
 * server's own `takeSocketsFromDesktop`. Used by frontDoor.test.ts.
 */
import { createHash } from "node:crypto";
import * as Http from "node:http";

import { takeSocketsFromDesktop } from "../../../../server/src/desktopSockets.ts";

const port = Number(process.argv[2]);
const server = Http.createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://x");
  const facts = {
    pid: process.pid,
    method: request.method,
    peer: request.socket.remoteAddress,
    cookie: request.headers.cookie ?? null,
    origin: request.headers.origin ?? null,
  };
  if (pathname === "/api/big") {
    response.end(Buffer.alloc(20_000_000, 7));
    return;
  }
  if (pathname === "/api/slow") {
    response.write("first,");
    setTimeout(() => response.end("last"), 300);
    return;
  }
  let bytes = 0;
  request.on("data", (chunk) => (bytes += chunk.length));
  request.on("end", () => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ...facts, bytes }));
  });
});
server.on("upgrade", (request, socket) => {
  const accept = createHash("sha1")
    .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const text = Buffer.from(`hello from ${process.pid}`);
  socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text]));
});
takeSocketsFromDesktop(server, { host: "127.0.0.1", port });
server.listen({ port, host: "127.0.0.1" }, () => {
  console.log(`listening=${server.listening} address=${JSON.stringify(server.address())}`);
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
