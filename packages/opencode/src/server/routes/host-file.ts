import { Hono } from "hono"
import { streamSSE } from "hono/streaming"
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { lookup } from "mime-types"
import z from "zod"

export interface HostFileEvent {
  seq: number
  path: string
  line?: number
  endLine?: number
  mode?: "rich" | "raw"
}

export interface HostPathOptions {
  home?: string
  roots?: string[]
  baseFile?: string
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif"])
const PDF_EXTS = new Set(["pdf"])

let eventSeq = 0
let latestOpen: HostFileEvent | null = null
const listeners = new Set<(event: HostFileEvent) => void>()

export function defaultHostFileRoots(home = os.homedir()): string[] {
  const extra = (process.env.OPENCODE_HOST_FILE_ROOTS ?? "")
    .split(/[:,]/)
    .map((s) => s.trim())
    .filter(Boolean)

  const candidates = [
    path.join(home, "artifacts"),
    path.join(home, "notes"),
    path.join(home, "repos"),
    path.join(home, ".config"),
    path.join(home, ".local", "state"),
    path.join(home, ".local", "share"),
    path.join(home, ".gemini", "antigravity-cli", "brain"),
    "/usr/share/omarchy",
    os.tmpdir(),
    ...extra,
  ]

  const out: string[] = []
  for (const dir of candidates) {
    const abs = path.resolve(dir)
    out.push(abs)
    try {
      const real = realpathSync(abs)
      if (real !== abs) out.push(real)
    } catch {
      // Root may not exist yet (e.g. ~/notes) — keep resolved path in allowlist.
    }
  }
  return [...new Set(out)]
}

function isWithinRoot(target: string, root: string): boolean {
  return target === root || target.startsWith(root + path.sep)
}

function isWithinAnyRoot(target: string, roots: string[]): boolean {
  return roots.some((root) => isWithinRoot(target, root))
}

function expandInputPath(raw: string, home: string, baseFile?: string): string {
  let clean = raw.trim()
  if (clean.includes("\0")) throw new Error("Invalid path")

  if (clean.startsWith("file://")) {
    const parsed = new URL(clean)
    clean = decodeURIComponent(parsed.pathname)
  } else if (clean === "~" || clean.startsWith("~/")) {
    clean = path.join(home, clean.slice(1))
  } else if (!path.isAbsolute(clean) && baseFile) {
    const cleanBase = baseFile.startsWith("~/") ? path.join(home, baseFile.slice(1)) : baseFile
    clean = path.resolve(path.dirname(cleanBase), clean)
  }

  return path.resolve(clean)
}

export function resolveAllowedHostPath(
  rawInput: string,
  opts: HostPathOptions = {},
): { logicalPath: string; realPath: string } {
  const home = opts.home ?? os.homedir()
  const roots = (opts.roots ?? defaultHostFileRoots(home)).map((r) => path.resolve(r))
  const expandedRoots = [...roots]
  for (const r of roots) {
    try {
      const real = realpathSync(r)
      if (!expandedRoots.includes(real)) expandedRoots.push(real)
    } catch {}
  }

  const logicalPath = expandInputPath(rawInput, home, opts.baseFile)
  if (!isWithinAnyRoot(logicalPath, expandedRoots)) {
    throw new Error(`Access denied outside allowlisted roots: ${logicalPath}`)
  }

  const realPath = existsSync(logicalPath) ? realpathSync(logicalPath) : logicalPath
  if (!isWithinAnyRoot(realPath, expandedRoots)) {
    throw new Error(`Access denied outside allowlisted roots (symlink target): ${realPath}`)
  }

  return { logicalPath, realPath }
}

function isWritable(realPath: string, mode: number): boolean {
  if ((mode & 0o222) === 0) return false
  try {
    accessSync(realPath, constants.W_OK)
    return true
  } catch {
    return false
  }
}

function findWikilinkTarget(slugOrName: string, searchDir: string): string | null {
  if (!existsSync(searchDir)) return null
  const clean = slugOrName.trim().replace(/^\/+/, "").split("#")[0]?.trim() ?? ""
  if (!clean) return null

  const direct = [clean, `${clean}.md`]
  for (const candidate of direct) {
    const abs = path.join(searchDir, candidate)
    if (existsSync(abs)) return abs
  }

  const normalized = clean.toLowerCase().replace(/\.md$/, "")
  const entries = readdirSync(searchDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue
    const stem = entry.name.replace(/\.md$/i, "").toLowerCase()
    if (stem === normalized || entry.name.toLowerCase() === clean.toLowerCase()) {
      return path.join(searchDir, entry.name)
    }
  }

  return null
}

function hasBinaryBytes(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096))
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return true
  }
  return false
}

const openSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  mode: z.enum(["rich", "raw"]).optional(),
})

export function HostFileRoutes(): Hono {
  return new Hono()
    .get("/content", async (c) => {
      const rawPath = c.req.query("path")
      const base = c.req.query("base")
      if (!rawPath) return c.json({ error: "path query param required" }, 400)

      let resolved: { logicalPath: string; realPath: string }
      try {
        resolved = resolveAllowedHostPath(rawPath, { baseFile: base || undefined })
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : "forbidden" }, 403)
      }

      if (!existsSync(resolved.realPath)) {
        return c.json({ error: "not found", path: resolved.logicalPath }, 404)
      }

      const st = lstatSync(resolved.realPath)
      const isDir = st.isDirectory()
      const name = path.basename(resolved.logicalPath)

      if (isDir) {
        const entries = readdirSync(resolved.realPath, { withFileTypes: true })
          .filter((entry) => !entry.name.startsWith(".tmp-"))
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((entry) => ({
            name: entry.name,
            path: path.join(resolved.logicalPath, entry.name),
            isDirectory: entry.isDirectory(),
          }))
        return c.json({
          path: resolved.logicalPath,
          realPath: resolved.realPath,
          name,
          readonly: true,
          kind: "directory",
          entries,
        })
      }

      const ext = path.extname(resolved.realPath).toLowerCase().slice(1)
      const mimeType = String(lookup(resolved.realPath) || "application/octet-stream")
      const readonly = !isWritable(resolved.realPath, st.mode)

      if (IMAGE_EXTS.has(ext)) {
        return c.json({
          path: resolved.logicalPath,
          realPath: resolved.realPath,
          name,
          readonly,
          kind: "image",
          mimeType,
        })
      }

      if (PDF_EXTS.has(ext)) {
        return c.json({
          path: resolved.logicalPath,
          realPath: resolved.realPath,
          name,
          readonly,
          kind: "pdf",
          mimeType,
        })
      }

      const bytes = await readFile(resolved.realPath)
      if (hasBinaryBytes(bytes)) {
        return c.json({
          path: resolved.logicalPath,
          realPath: resolved.realPath,
          name,
          readonly,
          kind: "binary",
          mimeType,
          size: bytes.length,
        })
      }

      return c.json({
        path: resolved.logicalPath,
        realPath: resolved.realPath,
        name,
        readonly,
        kind: "text",
        mimeType,
        size: bytes.length,
        content: bytes.toString("utf8"),
      })
    })
    .get("/raw", async (c) => {
      const rawPath = c.req.query("path")
      const base = c.req.query("base")
      const fallbackBase = c.req.query("realBase")
      if (!rawPath) return c.json({ error: "path query param required" }, 400)

      let resolved: { logicalPath: string; realPath: string }
      try {
        const primary = resolveAllowedHostPath(rawPath, { baseFile: base || undefined })
        if (!existsSync(primary.realPath) && fallbackBase && !path.isAbsolute(rawPath) && !rawPath.startsWith("file://")) {
          resolved = resolveAllowedHostPath(rawPath, { baseFile: fallbackBase })
        } else {
          resolved = primary
        }
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : "forbidden" }, 403)
      }

      if (!existsSync(resolved.realPath)) return c.json({ error: "not found" }, 404)
      const buf = await readFile(resolved.realPath)
      const mimeType = String(lookup(resolved.realPath) || "application/octet-stream")
      return new Response(new Uint8Array(buf), {
        headers: {
          "Content-Type": mimeType,
          "Cache-Control": "no-store",
        },
      })
    })
    .get("/resolve-link", (c) => {
      const raw = c.req.query("href")
      const base = c.req.query("base")
      const realBase = c.req.query("realBase")
      if (!raw) return c.json({ error: "href required" }, 400)

      const cleanHref = raw.split("#")[0]?.split("?")[0]?.trim() ?? ""
      if (!cleanHref) return c.json({ error: "empty href" }, 400)

      for (const candidateBase of [base, realBase]) {
        try {
          const resolved = resolveAllowedHostPath(cleanHref, { baseFile: candidateBase || undefined })
          if (existsSync(resolved.realPath)) {
            return c.json({ path: resolved.logicalPath, realPath: resolved.realPath })
          }
        } catch {
          // Try next base candidate.
        }
      }

      return c.json({ error: "not found" }, 404)
    })
    .get("/resolve-wikilink", (c) => {
      const target = c.req.query("target")
      const base = c.req.query("base")
      if (!target) return c.json({ error: "target required" }, 400)

      const home = os.homedir()
      const searchDirs = [
        ...(base ? [path.dirname(base)] : []),
        path.join(home, "artifacts"),
        path.join(home, "notes"),
      ]

      for (const dir of searchDirs) {
        try {
          resolveAllowedHostPath(dir)
        } catch {
          continue
        }
        const hit = findWikilinkTarget(target, dir)
        if (hit) {
          try {
            resolveAllowedHostPath(hit)
            return c.json({ path: hit })
          } catch {
            continue
          }
        }
      }

      return c.json({ error: "not found" }, 404)
    })
    .post("/open", async (c) => {
      let body: unknown
      try {
        body = await c.req.json()
      } catch {
        return c.json({ error: "invalid json" }, 400)
      }
      const parsed = openSchema.safeParse(body)
      if (!parsed.success) return c.json({ error: parsed.error.message }, 400)

      let resolved: { logicalPath: string; realPath: string }
      try {
        resolved = resolveAllowedHostPath(parsed.data.path)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : "forbidden" }, 403)
      }

      eventSeq += 1
      const ev: HostFileEvent = {
        seq: eventSeq,
        path: resolved.logicalPath,
        line: parsed.data.line,
        endLine: parsed.data.endLine,
        mode: parsed.data.mode,
      }
      latestOpen = ev
      for (const listener of listeners) {
        try {
          listener(ev)
        } catch {}
      }
      return c.json({ ok: true, event: ev })
    })
    .get("/events", async (c) => {
      return streamSSE(c, async (stream) => {
        let alive = true
        const send = async (name: string, payload: unknown) => {
          if (!alive) return
          try {
            await stream.writeSSE({ event: name, data: JSON.stringify(payload) })
          } catch {
            alive = false
          }
        }

        await send("connected", { latest: latestOpen })

        const onEvent = (ev: HostFileEvent) => {
          void send("open", ev)
        }
        listeners.add(onEvent)

        const heartbeat = setInterval(() => {
          void send("heartbeat", { ts: Date.now() })
        }, 15_000)

        stream.onAbort(() => {
          alive = false
          clearInterval(heartbeat)
          listeners.delete(onEvent)
        })

        while (alive) {
          await Bun.sleep(1000)
        }
      })
    })
    .post("/open-editor", async (c) => {
      let body: { path?: string }
      try {
        body = (await c.req.json()) as { path?: string }
      } catch {
        return c.json({ error: "invalid json" }, 400)
      }
      if (!body.path) return c.json({ error: "path required" }, 400)

      let resolved: { logicalPath: string; realPath: string }
      try {
        resolved = resolveAllowedHostPath(body.path)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : "forbidden" }, 403)
      }

      Bun.spawn(["omarchy-launch-editor", resolved.realPath], {
        stdout: "ignore",
        stderr: "ignore",
        stdin: "ignore",
        detached: true,
      })
      return c.json({ ok: true })
    })
}

/** Optional static SPA helper when `packages/app/dist` exists and Vite dev isn't in front of it. */
export function serveBuiltViewUi(appDistDir: string) {
  const indexHtml = path.join(appDistDir, "index.html")
  return async (c: { req: { method: string; path: string } }) => {
    if (c.req.method !== "GET" || !existsSync(indexHtml)) return null
    const reqPath = c.req.path
    if (reqPath !== "/view" && !reqPath.startsWith("/assets/") && reqPath !== "/oc-theme-preload.js") {
      return null
    }
    const candidate = reqPath === "/view" ? indexHtml : path.join(appDistDir, reqPath.replace(/^\/+/, ""))
    if (!candidate.startsWith(appDistDir) || !existsSync(candidate)) return null
    const buf = readFileSync(candidate)
    const mime = String(lookup(candidate) || "application/octet-stream")
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": mime } })
  }
}
