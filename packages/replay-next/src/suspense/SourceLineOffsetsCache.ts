import { SourceId } from "@replayio/protocol";
import { Cache, createCache } from "suspense";

import { getSourceAsync } from "replay-next/src/suspense/SourcesCache";
import { getLocationPositionLabel, isWasmUrl } from "replay-next/src/utils/source";
import { ReplayClientInterface } from "shared/client/types";

// The module byte offset of each line of a wasm source (index = line - 1), or null for other
// sources and for recordings whose runtime didn't report the offsets.
export const sourceLineOffsetsCache: Cache<
  [replayClient: ReplayClientInterface, sourceId: SourceId],
  number[] | null
> = createCache({
  config: { immutable: true },
  debugLabel: "SourceLineOffsets",
  getKey: ([replayClient, sourceId]) => sourceId,
  load: async ([replayClient, sourceId]) => {
    const source = await getSourceAsync(replayClient, sourceId);
    if (!isWasmUrl(source?.url)) {
      return null;
    }
    try {
      return await replayClient.getSourceLineOffsets(sourceId);
    } catch (error) {
      // Backends that predate the command can't report offsets either.
      return null;
    }
  },
});

export function getCachedLocationPositionLabel(
  url: string | null | undefined,
  location: { column: number; line: number; sourceId: SourceId }
): string {
  // The key ignores the client, so none is needed to look up a cached value.
  const lineOffsets = isWasmUrl(url)
    ? sourceLineOffsetsCache.getValueIfCached(null as any, location.sourceId) ?? null
    : null;
  return getLocationPositionLabel(url, location, lineOffsets);
}
