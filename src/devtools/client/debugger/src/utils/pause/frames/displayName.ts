/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at <http://mozilla.org/MPL/2.0/>. */

import type { PauseFrame } from "devtools/client/debugger/src/reducers/pause";
import { getCachedLocationPositionLabel } from "replay-next/src/suspense/SourceLineOffsetsCache";

// eslint-disable-next-line max-len
import { getFilename } from "../../source";

// Decodes an anonymous naming scheme that
// spider monkey implements based on "Naming Anonymous JavaScript Functions"
// http://johnjbarton.github.io/nonymous/index.html
const objectProperty = /([\w\d\$]+)$/;
const arrayProperty = /\[(.*?)\]$/;
const functionProperty = /([\w\d]+)[\/\.<]*?$/;
const annonymousProperty = /([\w\d]+)\(\^\)$/;

export function simplifyDisplayName(displayName?: string) {
  // if the display name has a space it has already been mapped
  if (!displayName || /\s/.exec(displayName)) {
    return displayName;
  }

  const scenarios = [objectProperty, arrayProperty, functionProperty, annonymousProperty];

  for (const reg of scenarios) {
    const match = reg.exec(displayName);
    if (match) {
      return match[1];
    }
  }

  return displayName;
}

const displayNameMap: Record<string, Record<string, string>> = {
  Babel: {
    tryCatch: "Async",
  },
  Backbone: {
    "extend/child": "Create Class",
    ".create": "Create Model",
  },
  jQuery: {
    "jQuery.event.dispatch": "Dispatch Event",
  },
  React: {
    // eslint-disable-next-line max-len
    "ReactCompositeComponent._renderValidatedComponentWithoutOwnerOrContext/renderedElement<":
      "Render",
    _renderValidatedComponentWithoutOwnerOrContext: "Render",
  },
  VueJS: {
    "renderMixin/Vue.prototype._render": "Render",
  },
  Webpack: {
    // eslint-disable-next-line camelcase
    __webpack_require__: "Bootstrap",
  },
};

function mapDisplayNames(frame: PauseFrame, library: keyof typeof displayNameMap) {
  const { displayName } = frame;
  return (displayNameMap[library] && displayNameMap[library][displayName]) || displayName;
}

function getFrameDisplayName(frame: PauseFrame) {
  // @ts-expect-error these fields really no longer exist on `frame`
  const { displayName, originalDisplayName, userDisplayName, name } = frame;
  return originalDisplayName || userDisplayName || displayName || name;
}

export function formatDisplayName(frame: PauseFrame, { shouldMapDisplayName = true } = {}) {
  const { library } = frame;
  let displayName = getFrameDisplayName(frame);
  if (library && shouldMapDisplayName) {
    displayName = mapDisplayNames(frame, library);
  }

  return simplifyDisplayName(displayName) || "<anonymous>";
}

export function formatCopyName(frame: PauseFrame) {
  const displayName = formatDisplayName(frame, undefined);
  if (!frame.source) {
    throw new Error("no frame source");
  }
  const fileName = getFilename(frame.source);
  const frameLocation = getCachedLocationPositionLabel(frame.source.url, frame.location);

  return `${displayName} (${fileName}#${frameLocation})`;
}
