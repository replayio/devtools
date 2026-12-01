/* Copyright 2020-2024 Record Replay Inc. */

import { execSync } from "child_process";
import * as path from "path";

import { getSecret } from "./aws_secrets";
import { install_build_products } from "./build_products";
import run_fe_tests from "./buildkite_run_fe_tests";
import {
  detectAndRecordBuildReason,
  fetchLatestChromiumBuildOnBranch,
  fetchRuntimeBuildIdFromChromiumBuildId,
  fetchRuntimeBuildIdFromChromiumBuildNumber,
} from "./detect_and_record_build_reason";

type TestRunner = (chromeBinaryPath: string) => Promise<void>;

async function run_fe_tests_from_build_id(
  os: string,
  arch: string,
  runtimeBuildId: string,
  runTests: TestRunner
) {
  console.group("BUILD PREP");
  console.time("BUILD PREP");
  process.env.RUNTIME_BUILD_ID = runtimeBuildId;
  let CHROME_BINARY_PATH = install_build_products(runtimeBuildId, os, arch);
  console.timeEnd("BUILD PREP");
  console.groupEnd();

  await runTests(CHROME_BINARY_PATH);
}

function buildUrl(pipelineSlug: string, buildNumber: string | number) {
  return `https://buildkite.com/replay/${pipelineSlug}/builds/${buildNumber}`;
}

function describeReason(markdownMessage: string, rebuild?: boolean) {
  // do something with `rebuild` here...
  execSync(`buildkite-agent annotate --style info "${markdownMessage}"`, {
    stdio: "inherit",
  });
}

export async function build_from_reason(
  os: string,
  arch: string,
  runTests: TestRunner = run_fe_tests
) {
  const buildReason = await detectAndRecordBuildReason();

  if (!process.env.BUILDKITE_TOKEN) {
    process.env.BUILDKITE_TOKEN = getSecret("prod/buildkite-retry-graphql-token", "us-east-2");
  }

  switch (buildReason.reason) {
    case "runtime-chromium-build-id": {
      describeReason(
        `Testing against chromium buildid ${buildReason.chromiumBuildId}`,
        buildReason.rebuild ?? false
      );
      await run_fe_tests_from_build_id(os, arch, buildReason.chromiumBuildId, runTests);
      break;
    }
    case "chromium-build-number": {
      describeReason(
        `Testing against chromium build number [#${buildReason.buildNumber}](${buildUrl(
          "chromium-build",
          buildReason.buildNumber
        )})`,
        buildReason.rebuild ?? false
      );
      const runtimeBuildId = await fetchRuntimeBuildIdFromChromiumBuildNumber(
        os,
        arch,
        buildReason.buildNumber
      );
      await run_fe_tests_from_build_id(os, arch, runtimeBuildId, runTests);
      break;
    }
    case "chromium-branch": {
      const buildkiteToken = process.env.BUILDKITE_TOKEN;
      if (!buildkiteToken) {
        throw new Error("Missing BUILDKITE_TOKEN");
      }

      const { buildId, buildNumber } = await fetchLatestChromiumBuildOnBranch(
        buildkiteToken,
        buildReason.branch
      );
      describeReason(
        `Testing against latest passed chromium build on branch \\\`${
          buildReason.branch
        }\\\`: [#${buildNumber}](${buildUrl("chromium-build", buildNumber)})`,
        buildReason.rebuild ?? false
      );
      const runtimeBuildId = await fetchRuntimeBuildIdFromChromiumBuildId(os, arch, buildId);
      await run_fe_tests_from_build_id(os, arch, runtimeBuildId, runTests);
      break;
    }
    case "triggered": {
      describeReason(
        `Testing triggered from [${buildReason.pipelineSlug}#${buildReason.buildNumber}](${buildUrl(
          buildReason.pipelineSlug,
          buildReason.buildNumber
        )})`,
        buildReason.rebuild ?? false
      );
      const runtimeBuildId = await fetchRuntimeBuildIdFromChromiumBuildId(
        os,
        arch,
        buildReason.buildId
      );
      await run_fe_tests_from_build_id(os, arch, runtimeBuildId, runTests);
      break;
    }
    default:
      throw new Error(`Unknown build reason: ${JSON.stringify(buildReason)}`);
  }
}
