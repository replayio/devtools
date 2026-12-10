import { Object as ProtocolObject } from "@replayio/protocol";

import { ObjectPreviewRendererProps } from "./types";
import styles from "./shared.module.css";

// Renders a wasm value the way Chrome does, as only its wasm type (e.g. "i32"). Its "type" and
// "value" properties are shown when it's expanded.
export default function WasmValueRenderer({ object }: ObjectPreviewRendererProps) {
  return <span className={styles.WasmValue}>{wasmValueProtocolObjectToType(object)}</span>;
}

export function wasmValueProtocolObjectToType(protocolObject: ProtocolObject) {
  const { className, preview } = protocolObject;
  const type = preview?.properties?.find(property => property.name === "type")?.value;

  return typeof type === "string" ? type : className;
}
