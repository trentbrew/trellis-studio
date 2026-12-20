import { $ } from "bun"
import fs from "node:fs/promises"
import path from "node:path"

import { copyBinaryToSidecarFolder, getCurrentSidecar, windowsify } from "./utils"

// Desktop sidecar builds run on developer machines that may not have CI's
// headroom. Use the lower-memory web build profile unless overridden.
process.env.OPENCODE_WEB_LOW_MEM ??= "1"
process.env.OPENCODE_WEB_HEAP_MB ??= "3072"

const RUST_TARGET = Bun.env.TAURI_ENV_TARGET_TRIPLE

const sidecarConfig = getCurrentSidecar(RUST_TARGET)

const binaryPath = windowsify(`../opencode/dist/${sidecarConfig.ocBinary}/bin/opencode`)

// --skip-install: a local sidecar is host-only. The install step fetches every
// platform binary for cross-compilation and trips over trellis's
// `@trellis.computer/ui: file:../trellis-ui/packages/core` dev dependency.
await (sidecarConfig.ocBinary.includes("-baseline")
  ? $`cd ../opencode && bun run build --single --baseline --skip-install`
  : $`cd ../opencode && bun run build --single --skip-install`)

await copyBinaryToSidecarFolder(binaryPath, RUST_TARGET)

// Cargo 1.90+ stages tauri-build's externalBin copy under
// target/<profile>/build instead of target/<profile>. Keep the runtime path
// current even when Cargo skips the build script.
const staged = path.join(
  "src-tauri",
  "target",
  "debug",
  "build",
  windowsify("opencode-cli"),
)
await fs.mkdir(path.dirname(staged), { recursive: true })
await fs.copyFile(binaryPath, staged)
