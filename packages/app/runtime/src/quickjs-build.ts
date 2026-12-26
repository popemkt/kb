// oxlint-disable-next-line typescript/triple-slash-reference -- an ambient declaration that a dependent's compile must see too
/// <reference path="./quickjs-wasm.d.ts" />
import build from "@jitl/quickjs-wasmfile-release-sync";
import wasm from "@jitl/quickjs-wasmfile-release-sync/wasm" with { type: "file" };
import { newVariant } from "quickjs-emscripten-core";

/**
 * QuickJS for a kb process, loaded with the first run. Its WebAssembly is a
 * file of its own: `bun compile` turns a `.wasm` file it sees imported into
 * machine code, and only interprets one that arrives any other way.
 */
export const processQuickJS = newVariant(build, {
  // A bundle names the file from its own folder, not from the working directory.
  wasmBinary: () => Bun.file(new URL(wasm, import.meta.url)).arrayBuffer(),
});
