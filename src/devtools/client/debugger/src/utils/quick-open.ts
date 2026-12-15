/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at <http://mozilla.org/MPL/2.0/>. */

type Dictionary<T> = Record<string, T | undefined>;

import type {
  FunctionMatch,
  FunctionOutline,
  Location,
  getSourceOutlineResult,
} from "@replayio/protocol";
import memoizeOne from "memoize-one";

import { Source } from "replay-next/src/suspense/SourcesCache";
import { getLocationPositionLabel } from "replay-next/src/utils/source";
import { truncate as truncateText } from "replay-next/src/utils/text";

import { SearchTypes } from "../reducers/quick-open";
import { getSourceClassnames, getTruncatedFileName } from "./source";

export const MODIFIERS: Record<string, SearchTypes> = {
  "@": "functions",
  "#": "variables",
  ":": "goto",
  "?": "shortcuts",
};

export interface SearchResult {
  id: string;
  value: string;
  title: string;
  secondaryTitle?: string;
  location?: { begin: Location; end?: Location };
  icon?: string;
  url?: string;
  subtitle?: string | number;
}

export function parseQuickOpenQuery(query: string): SearchTypes {
  const startsWithModifier =
    query[0] === "@" || query[0] === "#" || query[0] === ":" || query[0] === "?";

  if (startsWithModifier) {
    const modifier = query[0] as keyof typeof MODIFIERS;
    return MODIFIERS[modifier];
  }

  const isGotoSource = query.includes(":", 1);

  if (isGotoSource) {
    return "gotoSource";
  }

  return "sources";
}

export function parseLineColumn(query: string) {
  const [, line, column] = query.split(":");
  const lineNumber = parseInt(line, 10);
  const columnNumber = parseInt(column, 10);
  if (!isNaN(lineNumber)) {
    return {
      line: lineNumber,
      ...(!isNaN(columnNumber) ? { column: columnNumber } : null),
    };
  }
}

function formatSourceForList(source: Source, tabUrls: Set<string>) {
  const title = getTruncatedFileName(source);
  // `source.url` now includes query strings already
  const subtitle = truncateText(source.url!, { maxLength: 100, position: "start" });
  const value = source.url!;
  return {
    value,
    title,
    subtitle,
    icon: tabUrls.has(source.url!)
      ? "tab result-item-icon"
      : `result-item-icon ${getSourceClassnames(source)}`,
    id: source.id,
    url: source.url,
  };
}

export function formatSymbol(symbol: FunctionOutline, url?: string) {
  return {
    id: `${symbol.name}:${symbol.location.begin.line}`,
    title: symbol.name,
    subtitle: getLocationPositionLabel(url, symbol.location.begin),
    value: symbol.name,
    location: symbol.location,
  };
}

export function formatProjectFunctions(
  functions: FunctionMatch[],
  displayedSources: Map<string, Source>
) {
  const sourceFunctions = functions
    .map(({ name, loc }) => {
      const source = displayedSources.get(loc.sourceId);
      if (!source?.url) {
        return [];
      }

      return {
        id: `${name}:${loc.line}:${loc.column}`,
        title: name,
        subtitle: getLocationPositionLabel(source.url, loc),
        secondaryTitle: getTruncatedFileName(source),
        value: name,
        location: { begin: loc },
      };
    })
    .flat()
    .filter(i => i);

  return sourceFunctions;
}

const NO_FUNCTIONS_FOUND = { functions: [] };

export const formatSymbols = memoizeOne((symbols: getSourceOutlineResult | null, url?: string) => {
  if (!symbols) {
    return NO_FUNCTIONS_FOUND;
  }

  return {
    functions: symbols.functions.map(symbol => formatSymbol(symbol, url)),
  };
});

export function formatShortcutResults() {
  return [
    {
      value: "Search for a function in a file",
      title: `@ ${"Search functions…"}`,
      id: "@",
    },
    {
      value: "Search for a variable in a file",
      title: `# ${"Search variables…"}`,
      id: "#",
    },
    {
      value: "Go to a line number in a file",
      title: `: ${"Go to line…"}`,
      id: ":",
    },
  ];
}

export function formatSources(
  sourcesToDisplayByUrl: Dictionary<Source>,
  tabUrls: Set<string>,
  onlySourcesInTabs: boolean
) {
  const formattedSources = [];

  const seenContentHashes = new Set<string>();

  for (const url in sourcesToDisplayByUrl) {
    if (onlySourcesInTabs && !tabUrls.has(url)) {
      continue;
    }
    if (url.includes("webpack-internal") || url.includes(".css")) {
      continue;
    }
    const sourceToDisplay = sourcesToDisplayByUrl[url]!;

    if (seenContentHashes.has(sourceToDisplay.contentId)) {
      continue;
    }
    seenContentHashes.add(sourceToDisplay.contentId);
    formattedSources.push(formatSourceForList(sourceToDisplay, tabUrls));
  }

  return formattedSources;
}
