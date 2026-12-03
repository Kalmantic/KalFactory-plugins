import http from "node:http";

const port = Number.parseInt(process.env.PORT ?? "", 10);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error("PORT must be a positive integer");
}

const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ pid: process.pid, parentPid: process.ppid }));
});

process.on("SIGTERM", () => {});
server.listen(port, "127.0.0.1");
