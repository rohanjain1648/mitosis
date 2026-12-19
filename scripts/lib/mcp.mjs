// Minimal MCP Streamable HTTP client (gg answers application/json and returns Mcp-Session-Id; spike R7).
let nextId = 1;

async function readBody(res) {
  const contentType = res.headers.get("content-type") || "";
  const text = await res.text();
  if (!text) return null;
  if (contentType.includes("text/event-stream")) {
    const last = text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean).pop();
    return last ? JSON.parse(last) : null;
  }
  return JSON.parse(text);
}

export async function mcpRequest(url, method, params, session, timeoutMs = 60000) {
  const isNote = method.startsWith("notifications/");
  const payload = { jsonrpc: "2.0", method, ...(params ? { params } : {}), ...(isNote ? {} : { id: nextId++ }) };
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (session) headers["mcp-session-id"] = session;
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) });
  const newSession = res.headers.get("mcp-session-id") || session;
  if (!res.ok && !(isNote && res.status === 202)) throw new Error(`MCP ${method} -> HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await readBody(res);
  if (body && body.error) throw new Error(`MCP ${method} error: ${JSON.stringify(body.error)}`);
  return { result: body ? body.result : null, session: newSession };
}

export async function mcpClient(url) {
  const init = await mcpRequest(url, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mitosis-test", version: "1.0.0" } });
  const session = init.session;
  await mcpRequest(url, "notifications/initialized", undefined, session);
  let tools = null;
  const listTools = async () => (tools = (await mcpRequest(url, "tools/list", {}, session)).result.tools);
  const nameOf = async (bare) => {
    if (!tools) await listTools();
    return (tools.find((t) => t.name === bare || t.name.endsWith("." + bare)) || { name: bare }).name;
  };
  const call = async (bare, args = {}, timeoutMs) => {
    const r = await mcpRequest(url, "tools/call", { name: await nameOf(bare), arguments: args }, session, timeoutMs);
    const v = r.result?.structuredContent?.value ?? r.result?.content?.[0]?.text;
    if (r.result?.isError) throw new Error(`tool ${bare} failed: ${String(v).slice(0, 300)}`);
    return v;
  };
  const json = async (bare, args, timeoutMs) => JSON.parse(await call(bare, args, timeoutMs));
  return { session, listTools, call, json, serverInfo: init.result };
}
