import { createServer, type Server } from "node:net";

export function freePort(makeServer: () => Server = createServer): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = makeServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("expected a TCP address"));
        return;
      }
      const port = address.port;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
  });
}
