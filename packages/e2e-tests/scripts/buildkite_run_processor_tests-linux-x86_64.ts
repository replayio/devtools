/* Copyright 2026 Record Replay Inc. */

import run_processor_tests from "./buildkite_run_processor_tests";
import { build_from_reason } from "./buildkite_run_tests_from_reason";

build_from_reason("linux", "x86_64", run_processor_tests);
