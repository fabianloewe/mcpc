/**
 * Tests for starting new sessions on a running agent process.
 */

import {
  assertEquals,
  assertNotEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { acpTools } from "../src/acp-tool.ts";
import { type ACPProvider, createACPProvider } from "../src/provider.ts";

const AGENT = fileURLToPath(
  new URL("./fixtures/fake-agent.mjs", import.meta.url),
);

function provider(...flags: string[]): ACPProvider {
  const isDeno = "Deno" in globalThis;
  return createACPProvider({
    command: process.execPath,
    args: [...(isDeno ? ["run", "--allow-all"] : []), AGENT, ...flags],
    session: { cwd: process.cwd(), mcpServers: [] },
    persistSession: true,
  });
}

/** Runs one turn and returns its text and finish reason. */
async function turn(
  acp: ACPProvider,
  text: string,
  toolNames: string[] = [],
  modelId?: string,
) {
  acpTools(Object.fromEntries(toolNames.map((name) => [name, {}])) as never);
  const { stream } = await acp.languageModel(modelId).doStream({
    prompt: [{ role: "user", content: [{ type: "text", text }] }],
    tools: toolNames.map((name) => ({
      type: "function" as const,
      name,
      inputSchema: { type: "object" as const, properties: {} },
    })),
  });
  let output = "";
  let finish: string | undefined;
  for await (const part of stream) {
    if (part.type === "text-delta") output += part.delta;
    if (part.type === "finish") finish = part.finishReason.unified;
  }
  return { text: output, finish };
}

const report = async (
  acp: ACPProvider,
  tools: string[] = [],
  modelId?: string,
) => JSON.parse((await turn(acp, "report", tools, modelId)).text);

Deno.test("resetSession - new session on the same process, previous one closed", async () => {
  const acp = provider();
  try {
    const first = await report(acp);
    assertEquals(acp.canCloseSession(), true);
    await acp.resetSession();
    const second = await report(acp);

    assertEquals(second.pid, first.pid);
    assertNotEquals(second.sessionId, first.sessionId);
    assertEquals(second.closed, [first.sessionId]);
    assertEquals(acp.isAgentRunning(), true);
  } finally {
    acp.cleanup();
  }
});

Deno.test("resetSession - output of an earlier turn does not reach the next one", async () => {
  const acp = provider();
  try {
    const first = await turn(acp, "client-tool", ["host_tool"]);
    assertEquals(first, { text: "", finish: "tool-calls" });
    await acp.resetSession();

    assertEquals(await turn(acp, "hi"), { text: "hello", finish: "stop" });
  } finally {
    acp.cleanup();
  }
});

Deno.test("resetSession - each session gets its own tools", async () => {
  const acp = provider();
  try {
    assertEquals((await report(acp, ["alpha"])).tools, ["alpha"]);
    await acp.resetSession();
    assertEquals((await report(acp, ["beta"])).tools, ["beta"]);
    await acp.resetSession();
    assertEquals((await report(acp)).tools, []);
  } finally {
    acp.cleanup();
  }
});

Deno.test("resetSession - the model is not inherited from the previous session", async () => {
  const acp = provider();
  try {
    assertEquals((await report(acp, [], "small")).model, "small");
    await acp.resetSession();
    assertEquals((await report(acp)).model, "default");
    await acp.resetSession({ modelId: "small" });
    assertEquals((await report(acp)).model, "small");
  } finally {
    acp.cleanup();
  }
});

Deno.test("resetSession - fails when the agent cannot close sessions", async () => {
  const acp = provider("no-close");
  try {
    await turn(acp, "hi");
    assertEquals(acp.canCloseSession(), false);
    await assertRejects(() => acp.resetSession(), Error, "session/close");
  } finally {
    acp.cleanup();
  }
});

Deno.test("isAgentRunning - false before connecting, after cleanup and after the process dies", async () => {
  const acp = provider();
  assertEquals(acp.isAgentRunning(), false);
  try {
    const { pid } = await report(acp);
    process.kill(pid);
    for (let i = 0; i < 200 && acp.isAgentRunning(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assertEquals(acp.isAgentRunning(), false);
  } finally {
    acp.cleanup();
  }
  assertEquals(acp.isAgentRunning(), false);
});

Deno.test("a turn fails instead of hanging when the agent process dies", async () => {
  const acp = provider();
  try {
    const { pid } = await report(acp);
    await acp.resetSession();
    const { stream } = await acp.languageModel().doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hang" }] }],
    });
    process.kill(pid);
    const errors: string[] = [];
    for await (const part of stream) {
      if (part.type === "error") errors.push(String(part.error));
    }
    assertEquals(errors.length, 1);
    assertStringIncludes(errors[0], "agent process exited");
  } finally {
    acp.cleanup();
  }
});

Deno.test("a command that cannot start fails the call", async () => {
  const acp = createACPProvider({
    command: "/nonexistent/agent",
    session: { cwd: process.cwd(), mcpServers: [] },
  });
  await assertRejects(() => acp.initSession(), Error, "nonexistent");
});
