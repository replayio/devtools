#!/usr/bin/env ts-node

// Starts a processor for every example recording and waits until each one has finished
// processing, so the processor-session e2e tests open warm recordings instead of each test
// waiting for a cold start. E2E processors shut down after 5 minutes without activity, so run
// this shortly before the tests, set WARM_KEEPALIVE_MINUTES to keep pinging them while the
// tests run, or use RecordingWarmer's keepalive directly.

import { execFileSync } from "child_process";
import chalk from "chalk";

import examples from "../examples.json";
import { withExponentialBackoff } from "./exponential-backoff";

const MCP_URL = process.env.REPLAY_MCP_URL || "https://dispatch.replay.io/nut/mcp";
const API_KEY = process.env.RECORD_REPLAY_API_KEY;

const CONCURRENCY = Number(process.env.WARM_CONCURRENCY || 8);
const DEADLINE_MS = Number(process.env.WARM_DEADLINE_MINUTES || 20) * 60_000;
const WAIT_SECONDS_PER_CALL = 60;
const REQUEST_TIMEOUT_MS = (WAIT_SECONDS_PER_CALL + 30) * 1000;
// Any request to a processor resets its inactivity timer, so pinging well inside the
// 5 minute timeout keeps it running.
const KEEPALIVE_INTERVAL_MS = 3 * 60_000;
// When run as a script, keep the warmed recordings up until this long after the script
// started. Off by default.
const KEEPALIVE_MS = Number(process.env.WARM_KEEPALIVE_MINUTES || 0) * 60_000;

// Example keys whose recordings are expected to be unavailable.
export const SKIPPED_EXAMPLES = new Set(["deleted-replay"]);

type WarmState = "ready" | "processing" | "crashed" | "failed";

type WarmResult = {
  state: WarmState;
  phase: string;
  elapsedMs: number;
  error?: string;
  previousRun?: { reason: string; endedAt: string; unexpected: boolean };
};

export type Outcome = {
  exampleKey: string;
  recordingId: string;
  state: WarmState | "timed out" | "error";
  elapsedMs: number;
  detail?: string;
};

class McpSession {
  private headers: Record<string, string>;
  private nextId = 1;

  constructor(apiKey: string) {
    this.headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${apiKey}`,
      "x-replay-source": "devtools-e2e",
    };
  }

  async initialize() {
    const response = await this.post({
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "devtools-e2e-warm-recordings", version: "1.0.0" },
      },
      id: this.nextId++,
    });
    const sessionId = response.headers.get("mcp-session-id");
    if (sessionId) {
      this.headers["mcp-session-id"] = sessionId;
    }
    await readJsonRpcResult(response);
    await this.post({ method: "notifications/initialized" });
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const response = await this.post({
      method: "tools/call",
      params: { name, arguments: args },
      id: this.nextId++,
    });
    const result = await readJsonRpcResult(response);
    const text = (result.content ?? [])
      .filter(item => item.type === "text" && typeof item.text === "string")
      .map(item => item.text)
      .join("\n");
    if (result.isError) {
      throw new Error(`${name} failed: ${text}`);
    }
    return text;
  }

  private async post(body: Record<string, unknown>) {
    const response = await fetch(MCP_URL, {
      method: "POST",
      headers: this.headers,
      body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      // Requests occasionally stall without an error; fetch's own limit is five minutes.
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`MCP request failed: ${response.status} ${await response.text()}`);
    }
    return response;
  }
}

type ToolResult = {
  content?: { type: string; text?: string }[];
  isError?: boolean;
};

// The server answers with either plain JSON or a stream of server-sent events.
async function readJsonRpcResult(response: Response): Promise<ToolResult> {
  const body = await response.text();
  const messages = response.headers.get("content-type")?.includes("text/event-stream")
    ? body
        .split("\n\n")
        .map(event =>
          event
            .split("\n")
            .filter(line => line.startsWith("data:"))
            .map(line => line.replace(/^data:\s?/, ""))
            .join("")
        )
        .filter(data => data.length > 0)
    : [body];

  for (const message of messages.reverse()) {
    const json = JSON.parse(message);
    if (json.error) {
      throw new Error(json.error.message || JSON.stringify(json.error));
    }
    if (json.result) {
      return json.result;
    }
  }
  return {};
}

async function warmRecording(
  apiKey: string,
  exampleKey: string,
  recordingId: string,
  deadline: number
): Promise<Outcome> {
  const startedAt = Date.now();
  const session = new McpSession(apiKey);
  await withExponentialBackoff(() => session.initialize(), 1000, 5);

  let crashRetried = false;
  while (true) {
    const text = await withExponentialBackoff(
      async () => {
        try {
          return await session.callTool("WarmRecording", {
            recordingId,
            waitSeconds: Math.min(
              WAIT_SECONDS_PER_CALL,
              Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
            ),
          });
        } catch (error) {
          console.log(
            `${exampleKey} (${recordingId}): WarmRecording request failed: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
          throw error;
        }
      },
      1000,
      5
    );
    const result: WarmResult = JSON.parse(text);
    const elapsedMs = Date.now() - startedAt;

    if (result.state === "ready") {
      return { exampleKey, recordingId, state: "ready", elapsedMs };
    }
    if (result.state === "crashed" || result.state === "failed") {
      // The backend replaces a crashed processor with a fresh one on the next call after a
      // short delay. Crashes often repeat, so retry once.
      if (!crashRetried) {
        crashRetried = true;
        console.log(
          `${exampleKey} (${recordingId}): ${result.state}, retrying once: ${result.error ?? ""}`
        );
        await new Promise(resolve => setTimeout(resolve, 150_000));
        continue;
      }
      return { exampleKey, recordingId, state: result.state, elapsedMs, detail: result.error };
    }
    if (Date.now() >= deadline) {
      return { exampleKey, recordingId, state: "timed out", elapsedMs, detail: result.phase };
    }
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

type RecordingWarmerOptions = {
  // Warming a recording stops waiting at this time.
  deadline: number;
  // After a recording is warmed, keep pinging it until stop() so its processor stays up.
  keepAlive: boolean;
};

// Warms recordings as they are added, CONCURRENCY at a time.
export class RecordingWarmer {
  private active = 0;
  private waiting: (() => void)[] = [];
  private pending = new Set<Promise<void>>();
  private currentRecordingIds = new Map<string, string>();
  private keepAliveTimers = new Map<string, NodeJS.Timeout>();
  private reportedRestarts = new Set<string>();
  private stopped = false;
  private outcomes: Outcome[] = [];

  // Processors that shut down or crashed between keepalive pings, as "exampleKey: reason".
  readonly restarts: string[] = [];

  constructor(private apiKey: string, private options: RecordingWarmerOptions) {}

  // Adding a new recording id for an example that was already added replaces the old one.
  add(exampleKey: string, recordingId: string) {
    const previousRecordingId = this.currentRecordingIds.get(exampleKey);
    if (previousRecordingId === recordingId) {
      return;
    }
    if (previousRecordingId) {
      this.stopKeepAlive(previousRecordingId);
    }
    this.currentRecordingIds.set(exampleKey, recordingId);

    const task = this.warm(exampleKey, recordingId).finally(() => this.pending.delete(task));
    this.pending.add(task);
  }

  // Waits for every warm added so far. Returns false if the timeout passes first.
  async waitForPending(timeoutMs?: number): Promise<boolean> {
    const all = Promise.all(this.pending).then(() => true);
    if (timeoutMs === undefined) {
      return all;
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>(resolve => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      return await Promise.race([all, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  // Outcomes for the current recording of each example, ignoring replaced recordings.
  currentOutcomes() {
    return this.outcomes.filter(
      outcome => this.currentRecordingIds.get(outcome.exampleKey) === outcome.recordingId
    );
  }

  get addedCount() {
    return this.currentRecordingIds.size;
  }

  stop() {
    this.stopped = true;
    for (const recordingId of [...this.keepAliveTimers.keys()]) {
      this.stopKeepAlive(recordingId);
    }
  }

  private async warm(exampleKey: string, recordingId: string) {
    while (this.active >= CONCURRENCY) {
      await new Promise<void>(resolve => this.waiting.push(resolve));
    }
    this.active++;

    const startedAt = Date.now();
    let outcome: Outcome;
    try {
      outcome = await warmRecording(this.apiKey, exampleKey, recordingId, this.options.deadline);
    } catch (error) {
      outcome = {
        exampleKey,
        recordingId,
        state: "error",
        elapsedMs: Date.now() - startedAt,
        detail: errorMessage(error),
      };
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }

    const color = outcome.state === "ready" ? chalk.green : chalk.yellow;
    console.log(
      `${color(outcome.state.padEnd(10))} ${(outcome.elapsedMs / 1000).toFixed(0).padStart(4)}s  ${
        outcome.exampleKey
      } (${outcome.recordingId})${outcome.detail ? `: ${outcome.detail}` : ""}`
    );
    this.outcomes.push(outcome);

    // A recording still processing at the deadline gets pinged too, since the tests use it.
    const keepAlive = outcome.state === "ready" || outcome.state === "timed out";
    if (
      this.options.keepAlive &&
      keepAlive &&
      !this.stopped &&
      this.currentRecordingIds.get(exampleKey) === recordingId
    ) {
      const warmedAt = Date.now();
      const timer = setInterval(
        () => this.ping(exampleKey, recordingId, warmedAt),
        KEEPALIVE_INTERVAL_MS
      );
      timer.unref();
      this.keepAliveTimers.set(recordingId, timer);
    }
  }

  private stopKeepAlive(recordingId: string) {
    clearInterval(this.keepAliveTimers.get(recordingId));
    this.keepAliveTimers.delete(recordingId);
  }

  private async ping(exampleKey: string, recordingId: string, warmedAt: number) {
    try {
      const session = new McpSession(this.apiKey);
      await session.initialize();
      const result: WarmResult = JSON.parse(
        await session.callTool("WarmRecording", { recordingId, waitSeconds: 0 })
      );
      // A server that replaced an earlier one reports how that one ended on every call. Only a
      // server that ended after warming is a restart, and it is reported once.
      const { previousRun } = result;
      const restartKey = previousRun && `${recordingId}:${previousRun.endedAt}`;
      if (
        previousRun &&
        restartKey &&
        Date.parse(previousRun.endedAt) > warmedAt &&
        !this.reportedRestarts.has(restartKey)
      ) {
        this.reportedRestarts.add(restartKey);
        this.restarts.push(`${exampleKey}: ${previousRun.reason}`);
        console.log(
          chalk.yellow(
            `Keepalive: ${exampleKey} (${recordingId}) processor was restarted after ${previousRun.reason}`
          )
        );
      } else if (result.state === "crashed" || result.state === "failed") {
        console.log(chalk.yellow(`Keepalive: ${exampleKey} (${recordingId}) is ${result.state}`));
      }
    } catch (error) {
      console.log(
        chalk.yellow(`Keepalive: ${exampleKey} (${recordingId}) failed: ${errorMessage(error)}`)
      );
    }
  }
}

// Recordings that did not warm up are reported but don't fail anything; the tests that use
// them still run and show what that means for DevTools.
export function reportNotWarmed(outcomes: Outcome[]) {
  const notReady = outcomes.filter(outcome => outcome.state !== "ready");
  console.log(`\n${outcomes.length - notReady.length}/${outcomes.length} recordings ready`);

  for (const outcome of notReady) {
    if (process.env.GITHUB_ACTIONS) {
      console.log(
        `::warning title=Recording not warmed::${outcome.exampleKey} (${outcome.recordingId}): ${
          outcome.state
        }${outcome.detail ? ` - ${outcome.detail}` : ""}`
      );
    }
  }

  if (process.env.BUILDKITE && notReady.length > 0) {
    const lines = notReady.map(
      outcome =>
        `- \`${outcome.exampleKey}\` (${outcome.recordingId}): ${outcome.state}${
          outcome.detail ? ` - ${outcome.detail}` : ""
        }`
    );
    try {
      execFileSync(
        "buildkite-agent",
        [
          "annotate",
          "--style",
          "warning",
          "--context",
          "processor-e2e-warm",
          `${notReady.length}/${outcomes.length} recordings not warmed:\n\n${lines.join("\n")}`,
        ],
        { stdio: "inherit" }
      );
    } catch (error) {
      console.warn(`Failed to annotate the build: ${error}`);
    }
  }
}

export function getWarmApiKey() {
  if (!API_KEY) {
    throw new Error("RECORD_REPLAY_API_KEY must be set");
  }
  return API_KEY;
}

async function main() {
  const apiKey = getWarmApiKey();

  const onlyExamples = process.env.WARM_EXAMPLES
    ? new Set(process.env.WARM_EXAMPLES.split(",").filter(Boolean))
    : undefined;

  const recordings = Object.entries(examples)
    .filter(([exampleKey]) => !SKIPPED_EXAMPLES.has(exampleKey))
    .filter(([exampleKey]) => !onlyExamples || onlyExamples.has(exampleKey))
    .map(([exampleKey, example]) => ({ exampleKey, recordingId: example.recording }));

  console.log(
    `Warming ${recordings.length} recordings via ${MCP_URL} (${CONCURRENCY} at a time, ${
      DEADLINE_MS / 60_000
    } minute limit)`
  );

  const startTime = Date.now();
  const warmer = new RecordingWarmer(apiKey, {
    deadline: startTime + DEADLINE_MS,
    keepAlive: KEEPALIVE_MS > 0,
  });
  for (const { exampleKey, recordingId } of recordings) {
    warmer.add(exampleKey, recordingId);
  }
  await warmer.waitForPending();

  reportNotWarmed(warmer.currentOutcomes());

  const keepAliveRemainingMs = startTime + KEEPALIVE_MS - Date.now();
  if (keepAliveRemainingMs > 0) {
    console.log(`Keeping recordings warm for ${Math.round(keepAliveRemainingMs / 60_000)} minutes`);
    await new Promise(resolve => setTimeout(resolve, keepAliveRemainingMs));
  }
  warmer.stop();
}

if (require.main === module) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
