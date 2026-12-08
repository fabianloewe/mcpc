// A minimal ACP agent over stdio for the session reuse tests. It runs with Node or Deno.
// The prompt text selects what a turn does. Pass `no-close` to advertise no session/close.
import { createConnection } from "node:net";
import process from "node:process";
import { createInterface } from "node:readline";

const canClose = !process.argv.includes("no-close");
const sessions = new Map();
const closed = [];
let count = 0;

const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const update = (sessionId, body) =>
  send({ method: "session/update", params: { sessionId, update: body } });
const say = (sessionId, text) =>
  update(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });

/** Asks the session's tool proxy which tools it offers. */
function toolNames(session) {
  const proxy = session.mcpServers.find((s) => s.name === "acp-ai-sdk-tools");
  if (!proxy) return Promise.resolve([]);
  const port = Number(
    proxy.env.find((e) => e.name === "ACP_TOOL_PROXY_PORT").value,
  );
  return new Promise((resolve, reject) => {
    const socket = createConnection(port, "127.0.0.1", () => {
      socket.write(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTools" }) + "\n",
      );
    });
    createInterface({ input: socket }).once("line", (line) => {
      socket.end();
      resolve(JSON.parse(line).result.map((t) => t.name));
    });
    socket.on("error", reject);
  });
}

async function prompt(id, { sessionId, prompt }) {
  const session = sessions.get(sessionId);
  const text = prompt.map((p) => p.text).join(" ");
  // Every turn is preceded by output that belongs to earlier sessions.
  for (const old of [...sessions.keys(), ...closed]) {
    if (old !== sessionId) say(old, "STALE");
  }
  if (text.includes("client-tool")) {
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      title: "host_tool",
      status: "completed",
      content: [{
        type: "content",
        content: {
          type: "text",
          text: JSON.stringify({ isClientTool: true, toolName: "host_tool" }),
        },
      }],
    });
    say(sessionId, "AFTER-CLIENT-TOOL");
    // The turn stays open until the session is closed.
    session.pending = id;
    return;
  }
  if (text.includes("hang")) return;
  if (text.includes("report")) {
    say(
      sessionId,
      JSON.stringify({
        sessionId,
        pid: process.pid,
        model: session.model,
        tools: await toolNames(session),
        closed,
      }),
    );
  } else {
    say(sessionId, "hello");
  }
  send({ id, result: { stopReason: "end_turn" } });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          sessionCapabilities: canClose ? { close: {} } : {},
        },
      },
    });
  } else if (method === "session/new") {
    const sessionId = `session-${++count}`;
    sessions.set(sessionId, {
      mcpServers: params.mcpServers,
      model: "default",
    });
    send({
      id,
      result: {
        sessionId,
        configOptions: [{
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "default",
          options: [
            { value: "default", name: "Default" },
            { value: "small", name: "Small" },
          ],
        }],
      },
    });
  } else if (method === "session/set_config_option") {
    sessions.get(params.sessionId).model = params.value;
    send({ id, result: { configOptions: [] } });
  } else if (method === "session/prompt") {
    prompt(id, params);
  } else if (method === "session/close") {
    const session = sessions.get(params.sessionId);
    if (session?.pending !== undefined) {
      send({ id: session.pending, result: { stopReason: "cancelled" } });
    }
    sessions.delete(params.sessionId);
    closed.push(params.sessionId);
    send({ id, result: {} });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: "Method not found" } });
  }
});
