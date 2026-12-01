/* Copyright 2024 Record Replay Inc. */

import { exec, execSync, spawn } from "child_process";
import { readFileSync } from "fs";
import http from "http";
import os from "os";
import path from "path";
import chalk from "chalk";
import difference from "lodash/difference";
import size from "lodash/size";

import { getSecret } from "./aws_secrets";
import { withExponentialBackoff } from "./exponential-backoff";
import { ExampleInfo, getStats } from "./get-stats";
import {
  RecordingWarmer,
  SKIPPED_EXAMPLES,
  getWarmApiKey,
  reportNotWarmed,
} from "./warm-processor-recordings";

const CONFIG = {
  // Allow overriding recorder debug output.
  RecorderVerboseOverride: false,
};

// We use this for debugging purposes only.
let TestFileOverrideList: string[] = [];

// Disable some tests that we know to be problematic.
const TestFileBlockLists: Record<string, string[]> = {
  linux: [],
  darwin: [
    // This test has been failing for a long, long time.  disable it for now so
    // we can get back to green builds.
    // https://linear.app/replay/issue/TT-189/re-enable-failing-fe-tests
    "tests/inspector-elements-02_node-picker.test.ts",
  ],
  ALL: [
    // Disable some paint expectations. Paints and repaintGraphics have improved
    // but are not perfect. Let's revisit it once we see it have a real impact
    // on the user, or else, post GA.
    // https://linear.app/replay/issue/TT-189/re-enable-failing-fe-tests
    "tests/repaint-01.test.ts",
    "tests/repaint-06.test.ts",
  ],
};

const TestFileBlockList = new Set([
  ...TestFileBlockLists["ALL"],
  ...(TestFileBlockLists[os.platform()] || []),
]);

// Force some tests to run that we have recently fixed but not yet enabled everywhere.
const TestFileForceLists: Record<string, string[]> = {
  linux: [],
  darwin: [],
  ALL: [],
};

const TestFileForceList = new Set([
  ...TestFileForceLists["ALL"],
  ...(TestFileForceLists[os.platform()] || []),
]);

/**
 * Re-record all Chromium examples that save-examples.ts can record.
 */
function checkReRecord(testFile: string, exampleFileInfo: ExampleInfo) {
  const wouldNormallyTest =
    exampleFileInfo.runtime === "chromium" && !exampleFileInfo.requiresManualUpdate;

  const shouldBlockTest = TestFileBlockList.has(testFile);
  const shouldForceTest = TestFileForceList.has(testFile);

  if (shouldBlockTest && shouldForceTest) {
    throw new Error(`Test is both in Blocked and Forced: ${testFile}`);
  }

  if (shouldForceTest) {
    if (wouldNormallyTest) {
      console.warn(
        chalk.yellow(`🟡 FORCED: ${testFile} (would normally test.  remove it from force list?)`)
      );
    } else {
      console.warn(chalk.yellow(`✅ FORCED: ${testFile}`));
    }
    return true;
  }

  if (shouldBlockTest) {
    if (!wouldNormallyTest) {
      console.warn(
        chalk.yellow(
          `🟡 BLOCKED: ${testFile} (would not normally test.  remove it from block list?)`
        )
      );
    } else {
      console.warn(chalk.yellow(`❌ BLOCKED: ${testFile}`));
    }
    return false;
  }

  return wouldNormallyTest;
}

function computePct(current: number, total: number) {
  return Math.round((current / total) * 100);
}

/**
 * Get all examples that should re-record and their depending tests.
 */
export function gatherChromiumExamplesAndTests() {
  const { testFileToInfoMap, exampleToTestMap } = getStats();
  const testFiles = new Set<string>();
  const exampleFiles = new Set<string>();

  const remainingBlockedTests = new Set(TestFileBlockList);
  const remainingForcedTests = new Set(TestFileForceList);

  for (const [testFile, exampleFileInfo] of Object.entries(testFileToInfoMap)) {
    let shouldReRecord: boolean;
    if (TestFileOverrideList.length) {
      // Only pick from TestFileOverrideList.
      shouldReRecord = TestFileOverrideList.includes(testFile);
    } else {
      // Normal book-keeping.
      remainingBlockedTests.delete(testFile);
      remainingForcedTests.delete(testFile);
      shouldReRecord = checkReRecord(testFile, exampleFileInfo);
    }
    if (shouldReRecord) {
      testFiles.add(testFile);
      exampleFiles.add(exampleFileInfo.exampleName);
    }
  }

  console.log(
    `Examples (${exampleFiles.size}, ${computePct(
      exampleFiles.size,
      size(exampleToTestMap)
    )}%):\n ${Array.from(exampleFiles).join(", ")}`
  );
  console.log(
    `Tests (${testFiles.size}, ${computePct(
      testFiles.size,
      size(testFileToInfoMap)
    )}%):\n ${Array.from(testFiles).join(", ")}`
  );

  if (TestFileOverrideList.length) {
    // Only check TestFileOverrideList.
    const diff = difference(TestFileOverrideList, Array.from(testFiles));
    if (diff.length) {
      throw new Error(`TestFileOverrideList contained unknown tests: ${diff.join(",")}`);
    }
  } else {
    // Normal book-keeping.
    if (remainingBlockedTests.size) {
      throw new Error(
        `WARNING: TestFileBlockList contains unknown tests:\n ${Array.from(
          remainingBlockedTests
        ).join("\n ")}`
      );
    }
    if (remainingForcedTests.size) {
      throw new Error(
        `WARNING: TestFileForceList contains unknown tests:\n ${Array.from(
          remainingForcedTests
        ).join("\n ")}`
      );
    }
  }

  return { testFiles: Array.from(testFiles), exampleFiles: Array.from(exampleFiles) };
}

// transforms https://github.com/replayio/chromium.git or
// git@github.com:replayio/chromium to replayio/chromium
function githubUrlToRepository(url: string | undefined) {
  return url?.replace(/.*github.com[:\/](.*)\.git/, "$1");
}

function testHttpConnection(
  url: string,
  timeoutMs = 15000 // keep waiting for 15s total
): Promise<void> {
  const startTime = Date.now();
  return new Promise((resolve, reject) => {
    function attemptConnection() {
      const request = http.get(url, async (res: http.IncomingMessage) => {
        if (res.statusCode && res.statusCode < 500) {
          // As long as we can connect at all, we should be fine.
          resolve();
          return;
        }

        console.error(`Server is up, but responded with status code ${res.statusCode}`);

        if (Date.now() - startTime >= timeoutMs) {
          reject(
            new Error(`Server did not respond with 200 OK within ${timeoutMs / 1000} seconds`)
          );
          return;
        }

        setTimeout(attemptConnection, 1000); // Retry after 1 second
      });

      request.on("error", (err: Error & { code?: string }) => {
        if (err.code === "ECONNREFUSED") {
          if (Date.now() - startTime >= timeoutMs) {
            reject(new Error(`Failed to connect to the server within ${timeoutMs / 1000} seconds`));
            return;
          }

          setTimeout(attemptConnection, 1000); // Retry after 1 second if connection was refused
          return;
        }

        reject(new Error(`Error while trying to connect to the server: ${err.message}`));
      });

      request.end();
    }

    attemptConnection();
  });
}

export function getEnvWrapper(runInCI: boolean) {
  return runInCI && os.platform() === "linux" ? "xvfb-run" : "";
}

export function getTestRootPath() {
  return path.join(
    process.env.REPLAY_DIR ? path.join(process.env.REPLAY_DIR, "devtools") : ".",
    "packages/e2e-tests"
  );
}

export function prepareTestEnv(CHROME_BINARY_PATH: string | undefined) {
  CHROME_BINARY_PATH ||= process.env.REPLAY_CHROMIUM_EXECUTABLE_PATH;
  if (!CHROME_BINARY_PATH) {
    console.warn(
      "No chromium binary path (nor REPLAY_CHROMIUM_EXECUTABLE_PATH) provided. Using system default."
    );
  }
  if (CHROME_BINARY_PATH) {
    process.env.REPLAY_BROWSER_BINARY_PATH = CHROME_BINARY_PATH;
    process.env.REPLAY_CHROMIUM_EXECUTABLE_PATH = CHROME_BINARY_PATH;
    process.env.RECORD_REPLAY_PATH = CHROME_BINARY_PATH;
  }
  // process.env.RECORD_REPLAY_DIRECTORY =

  process.env.REPLAY_ENABLE_ASSERTS = process.env.RECORD_REPLAY_ENABLE_ASSERTS = "1";
  process.env.HASURA_ADMIN_SECRET ||= getSecret("prod/hasura-admin-secret", "us-east-2");
  process.env.DISPATCH_ADDRESS ||= "wss://dispatch.replay.io";
  process.env.AUTHENTICATED_TESTS_WORKSPACE_API_KEY = process.env.RECORD_REPLAY_API_KEY;
  process.env.RECORD_REPLAY_METADATA_SOURCE_REPOSITORY ||= githubUrlToRepository(
    process.env.RUNTIME_REPO
  );

  if (CONFIG.RecorderVerboseOverride) {
    process.env.RECORD_REPLAY_VERBOSE = "1";
  }

  // Debug replay:cli by default.
  process.env.DEBUG = "replay:cli";
}

// Like execSync with stdio inherited, but leaves the event loop free so recordings can be
// warmed while the command runs.
function execAsync(command: string, options: { cwd: string; env: NodeJS.ProcessEnv }) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, { ...options, shell: true, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Command failed (${signal ?? `exit code ${code}`}): ${command}`));
      }
    });
  });
}

export async function runPlaywrightTests(
  envWrapper: string,
  testRootPath: string,
  nWorkers: number,
  testFiles: string[]
) {
  await execAsync(
    `${envWrapper} npx playwright test --grep-invert node_ --project=replay-chromium --workers=${nWorkers} --retries=2 ${testFiles.join(
      " "
    )}`,
    {
      cwd: testRootPath,
      env: {
        ...process.env,
        // Replay the tests against prod backend devtools.
        PLAYWRIGHT_TEST_BASE_URL: "https://app.replay.io",
        REPLAY_API_KEY: process.env.RUNTIME_TEAM_API_KEY,
        REPLAY_UPLOAD: "1",

        // [RUN-3257] Enable JS ASSERTS:
        RECORD_REPLAY_JS_OBJECT_ASSERTS: "1",
        RECORD_REPLAY_JS_PROGRESS_ASSERTS: "1",
        RECORD_REPLAY_JS_PROGRESS_CHECKS: "1",
      },
    }
  );
}

// Publishes the re-recorded examples.json, so the recording ids used by a build can be looked
// up. The upload is best effort, so a failure here doesn't fail the tests.
function publishExamplesArtifact(testRootPath: string) {
  try {
    execSync("buildkite-agent artifact upload examples.json", {
      cwd: testRootPath,
      stdio: "inherit",
    });
  } catch (error) {
    console.warn(chalk.yellow(`Failed to upload examples.json artifact: ${error}`));
  }
}

const EXAMPLES_POLL_INTERVAL_MS = 5_000;
// How long the tests wait after SAVE-EXAMPLES for recordings that are still warming.
const WARM_WAIT_AFTER_SAVE_MS = 5 * 60_000;
const WARM_DEADLINE_MS = 45 * 60_000;

function examplesUsedByTests(testFiles: string[]) {
  const tests = new Set(testFiles);
  return Object.entries(getStats().exampleToTestMap)
    .filter(([, exampleTests]) => exampleTests.some(testFile => tests.has(testFile)))
    .map(([exampleKey]) => exampleKey)
    .filter(exampleKey => !SKIPPED_EXAMPLES.has(exampleKey));
}

// Warms each example recording as save-examples.ts uploads it, then keeps its processor running
// until the tests finish. A processor session on a recording without a running processor
// starts cold, which takes 10-20 seconds and has made tests time out.
class ProcessorWarmer {
  private warmer = new RecordingWarmer(getWarmApiKey(), {
    deadline: Date.now() + WARM_DEADLINE_MS,
    keepAlive: true,
  });
  private examplesPath: string;
  private exampleKeys: string[];
  private initialRecordingIds: Record<string, string>;
  private pollTimer: NodeJS.Timeout | undefined;

  constructor(testRootPath: string, testFiles: string[]) {
    this.examplesPath = path.join(testRootPath, "examples.json");
    this.exampleKeys = examplesUsedByTests(testFiles);
    this.initialRecordingIds = this.readRecordingIds() ?? {};
  }

  // save-examples.ts rewrites examples.json after each upload, so a changed recording id means
  // that example has been re-recorded.
  startWatching() {
    this.pollTimer = setInterval(() => this.addRecordings(true), EXAMPLES_POLL_INTERVAL_MS);
  }

  stopWatching() {
    clearInterval(this.pollTimer);
  }

  async finishWarming() {
    // Also warm examples that kept their old recording, so every test starts warm.
    this.addRecordings(false);
    console.log(`Waiting for ${this.warmer.addedCount} recordings to finish warming`);
    const finished = await this.warmer.waitForPending(WARM_WAIT_AFTER_SAVE_MS);
    if (!finished) {
      console.warn(
        chalk.yellow(
          `Some recordings were still warming after ${
            WARM_WAIT_AFTER_SAVE_MS / 60_000
          } minutes; starting the tests anyway`
        )
      );
    }
    reportNotWarmed(this.warmer.currentOutcomes());
  }

  stop() {
    this.warmer.stop();
    const { restarts } = this.warmer;
    if (restarts.length) {
      console.warn(
        chalk.yellow(
          `${restarts.length} processors restarted during the tests:\n ${restarts.join("\n ")}`
        )
      );
    }
  }

  private addRecordings(onlyReRecorded: boolean) {
    const recordingIds = this.readRecordingIds();
    if (!recordingIds) {
      return;
    }
    for (const exampleKey of this.exampleKeys) {
      const recordingId = recordingIds[exampleKey];
      if (
        recordingId &&
        (!onlyReRecorded || recordingId !== this.initialRecordingIds[exampleKey])
      ) {
        this.warmer.add(exampleKey, recordingId);
      }
    }
  }

  private readRecordingIds(): Record<string, string> | undefined {
    try {
      const examples: Record<string, { recording: string }> = JSON.parse(
        readFileSync(this.examplesPath, "utf8")
      );
      return Object.fromEntries(
        Object.entries(examples).map(([exampleKey, example]) => [exampleKey, example.recording])
      );
    } catch {
      // save-examples.ts may be partway through writing the file; the next poll reads it again.
      return undefined;
    }
  }
}

export default async function run_fe_tests(
  CHROME_BINARY_PATH: string | undefined,
  runInCI = true,
  nWorkers = 4,
  testOverrides?: string[]
) {
  if (testOverrides) {
    TestFileOverrideList = testOverrides;
  }
  console.group("START");
  console.time("START time");

  const envWrapper = getEnvWrapper(runInCI);
  const TestRootPath = getTestRootPath();
  // CI runs the tests against processor sessions. E2E_CONTROLLER_SESSIONS=1 switches back to
  // controller sessions.
  const useProcessorSessions = runInCI && !process.env.E2E_CONTROLLER_SESSIONS;
  console.log(`Running tests with ${useProcessorSessions ? "processor" : "controller"} sessions`);

  prepareTestEnv(CHROME_BINARY_PATH);

  let webProc;
  if (runInCI) {
    // Get ready.
    execSync("cp .env.sample .env", {
      stdio: "inherit",
    });

    // Start the webserver on port 3000 to avoid conflicting with the
    // buildkite agent health check endpoint which runs on port 8080.
    webProc = exec("npx next dev -p 3000", (error, stdout, stderr) => {
      if (error) {
        console.error(`yarn dev exec ERROR: ${error}`);
      }
      console.error(`yarn dev stdout: ${stdout}`);
      console.error(`yarn dev stderr: ${stderr}`);
    });

    // Debug: Allow verifying the replay-cli version.
    console.log(`Checking @replayio/replay version...`);
    execSync("npx replay version", {
      stdio: "inherit",
    });

    // make sure the dev server is up and running.
    console.log("waiting for dev server to start up");
    await testHttpConnection("http://localhost:3000/");
    console.log("dev server up, continuing with test");
  }

  try {
    console.timeEnd("START time");
    console.groupEnd();

    console.group("GATHER-EXAMPLES");
    console.time("GATHER-EXAMPLES time");
    const { exampleFiles, testFiles } = gatherChromiumExamplesAndTests();
    console.timeEnd("GATHER-EXAMPLES time");

    const warmer = useProcessorSessions ? new ProcessorWarmer(TestRootPath, testFiles) : undefined;

    console.group("SAVE-EXAMPLES");
    console.time("SAVE-EXAMPLES time");
    {
      const examplesCfg = exampleFiles?.length ? ` --example=${exampleFiles.join(",")}` : "";
      const saveExamplesCmd = `${envWrapper} ${path.join(
        "scripts/save-examples.ts"
      )} --runtime=chromium --target=browser ${examplesCfg}`;

      warmer?.startWatching();
      try {
        await withExponentialBackoff(
          () =>
            execAsync(saveExamplesCmd, {
              cwd: TestRootPath,
              env: {
                ...process.env,
                // Run the tests against the local dev server.
                PLAYWRIGHT_TEST_BASE_URL: "http://localhost:3000",
              },
            }),
          1000,
          3
        );
      } finally {
        warmer?.stopWatching();
      }

      // Without the wait, the next xvfb-run command can fail.
      execSync("sleep 5");

      if (process.env.BUILDKITE) {
        publishExamplesArtifact(TestRootPath);
      }
    }
    console.timeEnd("SAVE-EXAMPLES time");
    console.groupEnd();

    if (warmer) {
      console.group("WARM-RECORDINGS");
      console.time("WARM-RECORDINGS time");
      await warmer.finishWarming();
      console.timeEnd("WARM-RECORDINGS time");
      console.groupEnd();
    }

    if (useProcessorSessions) {
      process.env.E2E_PROCESSOR_SESSIONS = "1";
    }

    console.group("TESTS");
    console.time("TESTS time");
    try {
      await runPlaywrightTests(envWrapper, TestRootPath, nWorkers, testFiles);
    } finally {
      warmer?.stop();
    }
    console.timeEnd("TESTS time");
    console.groupEnd();
    // Make sure the web server shuts down.
    webProc?.kill("SIGKILL");

    // Without this, we can hang--no idea why.
    process.exit(0);
  } finally {
    // Make sure the web server shuts down in case of exceptions.
    webProc?.kill("SIGKILL");
  }
}

/** ###########################################################################
 * {@link main}
 * ##########################################################################*/

(async function main() {
  if (process.argv[1] === __filename) {
    const testWorkers = process.argv.slice(2);
    run_fe_tests(undefined, false, 1 /* nWorkers */, testWorkers);
  }
})();
