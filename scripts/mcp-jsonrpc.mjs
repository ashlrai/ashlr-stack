/**
 * Minimal JSON-RPC client over a spawned child's newline-delimited stdio —
 * the one place the release scripts and bundle test wire request ids to
 * responses. Not a general MCP client: no stderr handling, no timeouts
 * (callers own those), non-JSON lines are skipped.
 *
 *   const rpc = mcpJsonRpc(child);
 *   const init = await rpc.request("initialize", { ... });
 *   rpc.notify("notifications/initialized");
 *   const list = await rpc.request("tools/list");
 */
export function mcpJsonRpc(child) {
  let buf = "";
  let nextId = 0;
  const waiting = new Map();
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      waiting.get(msg.id)?.(msg);
    }
  });
  return {
    request(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    notify(method, params) {
      const message =
        params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params };
      child.stdin.write(`${JSON.stringify(message)}\n`);
    },
  };
}
