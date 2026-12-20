import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "bun:test"
import { HostFileRoutes, resolveAllowedHostPath } from "../../src/server/routes/host-file"

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("host-file routes", () => {
  it("resolves allowlisted paths and rejects escapes / traversal / unsafe symlinks", () => {
    const root = makeTempDir("hostfile-test-")
    const allowed = path.join(root, "artifacts")
    const outside = path.join(root, "secret")
    mkdirSync(allowed, { recursive: true })
    mkdirSync(outside, { recursive: true })
    writeFileSync(path.join(allowed, "ok.md"), "# OK\n")
    writeFileSync(path.join(outside, "nope.txt"), "secret\n")
    symlinkSync(path.join(outside, "nope.txt"), path.join(allowed, "escape.txt"))

    const ok = resolveAllowedHostPath(path.join(allowed, "ok.md"), { roots: [allowed] })
    expect(ok.logicalPath).toBe(path.join(allowed, "ok.md"))

    expect(() =>
      resolveAllowedHostPath(path.join(allowed, "..", "secret", "nope.txt"), { roots: [allowed] }),
    ).toThrow(/Access denied/)

    expect(() => resolveAllowedHostPath(path.join(allowed, "escape.txt"), { roots: [allowed] })).toThrow(
      /Access denied/,
    )
  })

  it("serves content, detects 0444 readonly mode, and records /open events", async () => {
    const root = makeTempDir("hostfile-http-")
    const file = path.join(root, "readonly.md")
    writeFileSync(file, "# Read-only\n")
    chmodSync(file, 0o444)

    process.env.OPENCODE_HOST_FILE_ROOTS = root
    const app = HostFileRoutes()

    const res = await app.request(`/content?path=${encodeURIComponent(file)}`)
    expect(res.status).toBe(200)
    const json = (await res.json()) as { readonly: boolean; kind: string; content: string }
    expect(json.readonly).toBe(true)
    expect(json.kind).toBe("text")
    expect(json.content).toBe("# Read-only\n")

    const openRes = await app.request("/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: file, line: 10, endLine: 20, mode: "raw" }),
    })
    expect(openRes.status).toBe(200)
    const openJson = (await openRes.json()) as { ok: boolean; event: { line: number; endLine: number } }
    expect(openJson.ok).toBe(true)
    expect(openJson.event.line).toBe(10)
    expect(openJson.event.endLine).toBe(20)

    chmodSync(file, 0o644)
    delete process.env.OPENCODE_HOST_FILE_ROOTS
  })
})
