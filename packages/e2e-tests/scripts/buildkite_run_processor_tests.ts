/* Copyright 2026 Record Replay Inc. */

// Runs the Chromium e2e tests against processor sessions. The controller step in the same
// build re-records the examples with the runtime under test and uploads the new examples.json;
// this waits for that artifact, warms the recordings, then runs the same tests as the
// controller step with processor sessions enabled.

import { execFileSync, execSync } from "child_process";
import chalk from "chalk";

import {
  gatherChromiumExamplesAndTests,
  getEnvWrapper,
  getTestRootPath,
  prepareTestEnv,
  runPlaywrightTests,
} from "./buildkite_run_fe_tests";
import { getStats } from "./get-stats";

const CONTROLLER_STEP_KEY = "runtime-e2e-linux";
const EXAMPLES_POLL_INTERVAL_MS = 20_000;
const EXAMPLES_WAIT_LIMIT_MS = 30 * 60_000;
const N_WORKERS = 4;

function examplesUsedByTests(testFiles: string[]) {
  const tests = new Set(testFiles);
  return Object.entries(getStats().exampleToTestMap)
    .filter(([, exampleTests]) => exampleTests.some(testFile => tests.has(testFile)))
    .map(([exampleKey]) => exampleKey);
}

async function downloadReRecordedExamples(testRootPath: string) {
  const startedAt = Date.now();
  while (true) {
    try {
      execSync(`buildkite-agent artifact download examples.json . --step ${CONTROLLER_STEP_KEY}`, {
        cwd: testRootPath,
        stdio: "inherit",
      });
      return;
    } catch {
      if (Date.now() - startedAt >= EXAMPLES_WAIT_LIMIT_MS) {
        throw new Error(
          `examples.json was not uploaded by step ${CONTROLLER_STEP_KEY} within ${
            EXAMPLES_WAIT_LIMIT_MS / 60_000
          } minutes`
        );
      }
      console.log("examples.json not uploaded yet, waiting...");
      await new Promise(resolve => setTimeout(resolve, EXAMPLES_POLL_INTERVAL_MS));
    }
  }
}

function annotate(style: "success" | "warning" | "error", message: string) {
  try {
    execFileSync(
      "buildkite-agent",
      ["annotate", "--style", style, "--context", "processor-e2e", message],
      { stdio: "inherit" }
    );
  } catch (error) {
    console.warn(chalk.yellow(`Failed to annotate the build: ${error}`));
  }
}

export default async function run_processor_tests(CHROME_BINARY_PATH: string | undefined) {
  const envWrapper = getEnvWrapper(true);
  const testRootPath = getTestRootPath();

  prepareTestEnv(CHROME_BINARY_PATH);
  execSync("cp .env.sample .env", { stdio: "inherit" });

  // Gather before downloading: the test list depends only on the example metadata, which
  // save-examples.ts leaves unchanged.
  console.group("GATHER-EXAMPLES");
  const { testFiles } = gatherChromiumExamplesAndTests();
  const warmExamples = examplesUsedByTests(testFiles);
  console.groupEnd();

  console.group("WAIT-FOR-EXAMPLES");
  console.time("WAIT-FOR-EXAMPLES time");
  try {
    await downloadReRecordedExamples(testRootPath);
  } catch (error) {
    annotate("error", `Processor-session e2e tests did not run: ${error}`);
    throw error;
  }
  console.timeEnd("WAIT-FOR-EXAMPLES time");
  console.groupEnd();

  console.group("WARM-RECORDINGS");
  console.time("WARM-RECORDINGS time");
  try {
    execSync("yarn ts-node scripts/warm-processor-recordings.ts", {
      cwd: testRootPath,
      stdio: "inherit",
      env: { ...process.env, WARM_EXAMPLES: warmExamples.join(",") },
    });
  } catch (error) {
    // Unwarmed recordings only make the tests slower, so keep going.
    console.warn(chalk.yellow(`Warming recordings failed: ${error}`));
  }
  console.timeEnd("WARM-RECORDINGS time");
  console.groupEnd();

  console.group("TESTS");
  console.time("TESTS time");
  let passed = true;
  try {
    runPlaywrightTests(envWrapper, testRootPath, N_WORKERS, testFiles);
  } catch {
    passed = false;
  }
  console.timeEnd("TESTS time");
  console.groupEnd();

  if (passed) {
    annotate("success", `Processor-session e2e tests passed (${testFiles.length} test files)`);
  } else {
    annotate(
      "warning",
      `Processor-session e2e tests failed. See the TESTS section of the job log for the failing tests.`
    );
  }

  // Without this, the process can hang after the tests finish.
  process.exit(passed ? 0 : 1);
}
