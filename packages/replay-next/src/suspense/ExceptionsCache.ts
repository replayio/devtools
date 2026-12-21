import {
  PauseId,
  PointDescription,
  PointSelector,
  Value,
  getExceptionValueResult,
} from "@replayio/protocol";
import { createCache } from "suspense";

import { ReplayClientInterface } from "shared/client/types";

import { createAnalysisCache } from "./AnalysisCache";
import { cachePauseData } from "./PauseCache";
import { sourcesByIdCache } from "./SourcesCache";

export type UncaughtException = PointDescription & {
  type: "UncaughtException";
};

export const exceptionsCache = createAnalysisCache<
  UncaughtException,
  [
    // This param enables the useImperativeIntervalCacheValues() hook to be called unconditionally
    // without requiring the client to fetch exceptions data unnecessarily
    enabled: boolean
  ]
>(
  "ExceptionsCache",
  enabled => `${enabled}`,
  (client, begin, end, enabled) =>
    enabled ? client.findPoints(pointSelector, { begin, end }) : [],
  () => ({ selector: pointSelector, expression: "[]" }),
  transformPoint
);

const pointSelector: PointSelector = { kind: "exceptions" };

function transformPoint(pointDescription: PointDescription): UncaughtException {
  return { type: "UncaughtException", ...pointDescription };
}

// The frames of a process which aborted, e.g. after running out of memory, are unwound
// by the recording's end. A pause at the end of such a frame has the reason the runtime
// gave for the abort as its exception, a string, and the kind tells it from a thrown one.
type PauseException = {
  exception: Value | undefined;
  kind: "abort" | undefined;
};

// @replayio/protocol doesn't have this field yet.
type ExceptionValueResult = getExceptionValueResult & { kind?: "abort" };

export const pauseExceptionCache = createCache<
  [client: ReplayClientInterface, pauseId: PauseId],
  PauseException
>({
  config: { immutable: true },
  debugLabel: "PauseExceptionCache",
  getKey: ([client, pauseId]) => pauseId,
  load: async ([client, pauseId]) => {
    const result: ExceptionValueResult = await client.getExceptionValue(pauseId);
    const sources = await sourcesByIdCache.readAsync(client);
    cachePauseData(client, sources, pauseId, result.data);
    return { exception: result.exception, kind: result.kind };
  },
});

export const exceptionValueCache = createCache<
  [client: ReplayClientInterface, pauseId: PauseId],
  Value | undefined
>({
  config: { immutable: true },
  debugLabel: "ExceptionValueCache",
  getKey: ([client, pauseId]) => pauseId,
  load: async ([client, pauseId]) =>
    (await pauseExceptionCache.readAsync(client, pauseId)).exception,
});
