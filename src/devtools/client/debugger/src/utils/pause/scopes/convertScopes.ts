import { Frame, NamedValue, ObjectId, PauseId, Scope } from "@replayio/protocol";

import { assert } from "protocol/utils";
import { getCachedObject } from "replay-next/src/suspense/ObjectPreviews";

import { simplifyDisplayName } from "../frames";

export interface ConvertedBindingsScope {
  type: "bindings";
  title?: string;
  bindings: NamedValue[];
}

export interface ConvertedObjectScope {
  type: "object";
  title?: string;
  objectId: ObjectId;
}

export type ConvertedScope = ConvertedBindingsScope | ConvertedObjectScope;

// Wasm frames get the same scopes as in Chrome, in the order they arrive: "Expression" (the
// operand stack), "Local" and "Module". Their bindings keep that order too, since stack
// entries and locals are positional, and they're shown even when empty.
export function convertScopes(
  scopes: Scope[],
  frame: Frame,
  pauseId: PauseId,
  isWasmFrame = false
): ConvertedScope[] {
  const convertedScopes: ConvertedScope[] = [];
  for (let i = 0; i < scopes.length; i++) {
    const scope = scopes[i];
    const convertedScope = convertScope(
      scope,
      frame,
      i === 0 && !isWasmFrame,
      pauseId,
      isWasmFrame
    );
    if (!convertedScope) {
      continue;
    }
    const prevScope = i > 0 ? scopes[i - 1] : undefined;
    if (prevScope?.functionLexical && scope.type === "function") {
      assert(
        convertedScope.type === "bindings",
        "converted function scope must be of bindings type"
      );
      const prevConvertedScope = convertedScopes.pop()!;
      assert(
        prevConvertedScope.type === "bindings",
        "converted functionLexical scope must be of bindings type"
      );
      convertedScope.bindings.push(...prevConvertedScope.bindings);
      convertedScope.bindings.sort((a, b) => a.name!.localeCompare(b.name!));
    }
    convertedScopes.push(convertedScope);
  }

  if (isWasmFrame) {
    return convertedScopes;
  }
  return convertedScopes.filter(scope => scope.type !== "bindings" || scope.bindings.length);
}

function convertScope(
  scope: Scope,
  frame: Frame,
  addThis: boolean,
  pauseId: PauseId,
  isWasmFrame: boolean
): ConvertedScope {
  if (scope.bindings) {
    const bindings = scope.bindings ? [...scope.bindings] : [];
    if (addThis && frame.this) {
      bindings.push({ ...frame.this, name: "<this>" });
    }
    if (!isWasmFrame) {
      bindings.sort((a, b) => a.name!.localeCompare(b.name!));
    }
    return {
      type: "bindings",
      title: isWasmFrame ? getWasmScopeTitle(scope) : getScopeTitle(scope),
      bindings,
    };
  } else {
    assert(scope.object, `a scope without bindings must have an object`);
    return {
      type: "object",
      title:
        (isWasmFrame && getWasmScopeTitle(scope)) ||
        getCachedObject(pauseId, scope.object)?.className,
      objectId: scope.object,
    };
  }
}

function getScopeTitle(scope: Scope) {
  if (scope.type === "function") {
    const name = scope.functionName;
    if (name) {
      return simplifyDisplayName(name);
    } else {
      return "<anonymous>";
    }
  }
  // An ES module's top-level scope, which isn't in @replayio/protocol's ScopeType yet.
  const type: string = scope.type;
  if (type === "module") {
    return "Module";
  }
  return "Block";
}

function getWasmScopeTitle(scope: Scope) {
  // Wasm locals arrive as a function scope. The other two scope types aren't in
  // @replayio/protocol's ScopeType yet.
  const type: string = scope.type;
  switch (type) {
    case "function":
      return "Local";
    case "module":
      return "Module";
    case "wasmExpressionStack":
      return "Expression";
  }
  return undefined;
}
