import { once } from "node:events";
import { linkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

// Add synthetic responses here as the panel starts using more of the board contract.
const routes = new Map([
  ["GET /api/health", (port) => ({ port, version: "0.0.0-demo" })],
]);

export async function startBoard(home) {
  const board = createServer((req, res) => {
    const answer = routes.get(`${req.method} ${req.url}`);
    res.writeHead(answer ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify(answer?.(board.address().port) ?? {}));
  });
  board.listen(0, "127.0.0.1");
  await once(board, "listening");
  // Discovery uses the filename alone. A real board's file contains a secret.
  try {
    const marker = join(home, "empty-marker");
    writeFileSync(marker, "", { flag: "wx" });
    try {
      linkSync(marker, join(home, `compass-${board.address().port}.json`));
    } finally {
      unlinkSync(marker);
    }
    return board;
  } catch (error) {
    board.close();
    throw error;
  }
}
