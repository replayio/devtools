import { getLocationPositionLabel } from "./source";

describe("getLocationPositionLabel", () => {
  const wasmUrl = "wasm://wasm/0e2a4f26";

  it("shows the line of a JavaScript location", () => {
    expect(getLocationPositionLabel("https://example.com/app.js", { line: 12, column: 4 })).toBe(
      "12"
    );
  });

  it("shows a wasm location's column as a hex byte offset", () => {
    expect(getLocationPositionLabel(wasmUrl, { line: 12, column: 0x1f3 })).toBe("0x1f3");
  });

  it("takes a column-0 wasm location's offset from the line offsets", () => {
    expect(getLocationPositionLabel(wasmUrl, { line: 2, column: 0 }, [0, 0x2a])).toBe("0x2a");
  });

  it("falls back to the line without line offsets", () => {
    expect(getLocationPositionLabel(wasmUrl, { line: 2, column: 0 })).toBe("2");
  });
});
