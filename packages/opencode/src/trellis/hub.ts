/**
 * Global hub graph client (turtleos ADR 0001, Trellis ADR 0065).
 *
 * The hub is the machine's one durable graph: `trellis db serve` on
 * `127.0.0.1:4310`, backed by `$XDG_DATA_HOME/trellis/hub`. The server is the
 * only writer, so Studio reads entities over HTTP and writes deltas through
 * `POST /batch { apply }`.
 *
 * Reads are served from an in-memory mirror hydrated on start and refreshed on
 * an interval, which keeps the existing synchronous EAVStore surface intact
 * (store-sdk, notes, memory, calendar, design, agent tools). Writes update the
 * mirror optimistically and are queued as one hub op per flush, so a caller
 * that can await `flush()` still sees the hub's validation error.
 *
 * Resolution order: `TRELLIS_HUB_URL` (+ `TRELLIS_HUB_API_KEY`), then
 * `TRELLIS_HUB_DIR`, then `$XDG_DATA_HOME/trellis/hub`, reading
 * `.trellis-db.json` for `url`/`port` and `apiKey`. `TRELLIS_HUB=off` or
 * `TRELLIS_HUB_DISABLED=1` forces the local workspace engine.
 */
import { EAVStore } from "trellis/core"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { Log } from "../util/log"

export namespace Hub {
  const log = Log.create({ service: "trellis.hub" })

  export type Raw = string | number | boolean
  export type Fact = { e: string; a: string; v: Raw }
  export type Link = { e1: string; a: string; e2: string }
  export type Target = { url: string; apiKey?: string }
  export type Delta = { facts?: Fact[]; deleteFacts?: Fact[]; links?: Link[]; deleteLinks?: Link[] }

  const PAGE = 1000
  const LIMIT = 5000
  const REFRESH = 5000
  const TIMEOUT = 3000

  function on(value: string | undefined) {
    return value === "1" || value === "true"
  }

  function off(env: NodeJS.ProcessEnv) {
    const mode = env.TRELLIS_HUB?.toLowerCase()
    if (mode === "0" || mode === "false" || mode === "off" || mode === "local") return true
    if (on(env.TRELLIS_HUB_DISABLED)) return true
    // `bun test` sets NODE_ENV=test. Tests are hermetic unless they opt in.
    if (env.NODE_ENV === "test" && !on(env.TRELLIS_HUB_TEST)) return true
    return false
  }

  function url(value: string) {
    return value.trim().replace(/\/+$/, "")
  }

  function config(dir: string): { url?: string; port?: number; dbPath?: string; apiKey?: string } | undefined {
    try {
      return JSON.parse(readFileSync(join(dir, ".trellis-db.json"), "utf8"))
    } catch {
      return undefined
    }
  }

  /** Resolve the hub, or undefined when disabled/unconfigured. */
  export function target(env: NodeJS.ProcessEnv = process.env): Target | undefined {
    if (off(env)) return undefined
    if (env.TRELLIS_HUB_URL) return { url: url(env.TRELLIS_HUB_URL), apiKey: env.TRELLIS_HUB_API_KEY }

    const data = env.XDG_DATA_HOME || join(homedir(), ".local", "share")
    const dir = env.TRELLIS_HUB_DIR || join(data, "trellis", "hub")
    const cfg = config(dir)
    if (!cfg) return undefined
    if (cfg.url) return { url: url(cfg.url), apiKey: cfg.apiKey ?? env.TRELLIS_HUB_API_KEY }
    if (cfg.port) return { url: `http://127.0.0.1:${cfg.port}`, apiKey: cfg.apiKey ?? env.TRELLIS_HUB_API_KEY }
    if (cfg.dbPath) return { url: "http://127.0.0.1:4310", apiKey: cfg.apiKey ?? env.TRELLIS_HUB_API_KEY }
    return undefined
  }

  function raw(value: unknown): value is Raw {
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
  }

  function list(value: unknown): unknown[] {
    return Array.isArray(value) ? value : []
  }

  function fact(value: unknown): Fact | undefined {
    const item = value as { e?: unknown; a?: unknown; v?: unknown }
    if (typeof item?.e !== "string" || typeof item?.a !== "string" || !raw(item.v)) return undefined
    return { e: item.e, a: item.a, v: item.v }
  }

  function link(value: unknown): Link | undefined {
    const item = value as { e1?: unknown; a?: unknown; e2?: unknown }
    if (typeof item?.e1 !== "string" || typeof item?.a !== "string" || typeof item?.e2 !== "string") return undefined
    return { e1: item.e1, a: item.a, e2: item.e2 }
  }

  function text(res: Response) {
    return res
      .text()
      .then((body) => {
        try {
          const json = JSON.parse(body) as { message?: string; error?: string }
          return json.message ?? json.error ?? body
        } catch {
          return body
        }
      })
      .catch(() => "")
  }

  function merge(deltas: Delta[]): Delta {
    const facts: Fact[] = []
    const deleteFacts: Fact[] = []
    const links: Link[] = []
    const deleteLinks: Link[] = []
    for (const delta of deltas) {
      if (delta.facts) facts.push(...delta.facts)
      if (delta.deleteFacts) deleteFacts.push(...delta.deleteFacts)
      if (delta.links) links.push(...delta.links)
      if (delta.deleteLinks) deleteLinks.push(...delta.deleteLinks)
    }
    return { facts, deleteFacts, links, deleteLinks }
  }

  function size(delta: Delta) {
    return (
      (delta.facts?.length ?? 0) +
      (delta.deleteFacts?.length ?? 0) +
      (delta.links?.length ?? 0) +
      (delta.deleteLinks?.length ?? 0)
    )
  }

  function split(delta: Delta): Delta[] {
    if (size(delta) <= LIMIT) return [delta]
    const facts = [...(delta.facts ?? [])]
    const deleteFacts = [...(delta.deleteFacts ?? [])]
    const links = [...(delta.links ?? [])]
    const deleteLinks = [...(delta.deleteLinks ?? [])]
    const out: Delta[] = []
    while (facts.length || deleteFacts.length || links.length || deleteLinks.length) {
      let room = LIMIT
      const take = <T>(list: T[]) => {
        const picked = list.splice(0, room)
        room -= picked.length
        return picked
      }
      const next: Delta = {}
      const add = take(facts)
      const del = take(deleteFacts)
      const link = take(links)
      const unlink = take(deleteLinks)
      if (add.length) next.facts = add
      if (del.length) next.deleteFacts = del
      if (link.length) next.links = link
      if (unlink.length) next.deleteLinks = unlink
      out.push(next)
    }
    return out
  }

  function kind(delta: Delta) {
    if (delta.facts?.length) return "addFacts"
    if (delta.links?.length) return "addLinks"
    if (delta.deleteFacts?.length) return "deleteFacts"
    return "deleteLinks"
  }

  export class State {
    readonly url: string
    readonly key?: string
    store = new EAVStore()
    syncedAt = 0
    error?: string
    /** Op-log cursor: everything before this index is in the mirror. */
    ops = 0
    private queue: Array<{ delta: Delta; meta?: Record<string, unknown> }> = []
    private hydrating?: Promise<void>
    private flushing?: Promise<void>
    private syncing?: Promise<void>
    private timer?: ReturnType<typeof setInterval>

    constructor(target: Target) {
      this.url = url(target.url)
      this.key = target.apiKey
    }

    private headers(): Record<string, string> {
      const out: Record<string, string> = { "content-type": "application/json" }
      if (this.key) out.authorization = `Bearer ${this.key}`
      return out
    }

    private async request(path: string, init?: RequestInit) {
      return fetch(`${this.url}${path}`, {
        ...init,
        headers: { ...this.headers(), ...(init?.headers as Record<string, string> | undefined) },
        signal: AbortSignal.timeout(TIMEOUT),
      })
    }

    /** Full snapshot, then catch up from the op log so nothing slips through. */
    async hydrate() {
      if (this.hydrating) return this.hydrating
      // Never clobber optimistic writes with a snapshot older than them.
      if (this.flushing) return
      this.hydrating = this.full().finally(() => {
        this.hydrating = undefined
      })
      return this.hydrating
    }

    private async count() {
      // /health carries the op count, so an idle poll costs no journal read.
      const health = await this.request("/health")
      if (health.ok) {
        const body = (await health.json()) as { ops?: number }
        if (typeof body.ops === "number") return body.ops
      }
      const res = await this.request("/ops?limit=1&offset=0")
      if (!res.ok) throw new Error(`hub ${res.status} on /ops: ${await text(res)}`)
      const body = (await res.json()) as { total?: number }
      return Number(body.total ?? 0)
    }

    private async full() {
      // Count first, then snapshot: ops written during the snapshot are replayed
      // by `sync()`, so the mirror does not skip a concurrent write.
      const start = await this.count()
      const facts: Fact[] = []
      const links: Link[] = []
      for (let offset = 0; ; offset += PAGE) {
        const res = await this.request(`/entities?limit=${PAGE}&offset=${offset}&facts=1&links=1`)
        if (!res.ok) throw new Error(`hub ${res.status} on /entities: ${await text(res)}`)
        const body = (await res.json()) as {
          data?: Array<Record<string, unknown>>
          total?: number
        }
        const rows = Array.isArray(body.data) ? body.data : []
        for (const row of rows) {
          const id = typeof row.id === "string" ? row.id : undefined
          if (!id) continue
          const all = Array.isArray(row["@facts"]) ? row["@facts"] : []
          if (all.length) {
            for (const item of all) {
              const entry = fact(item)
              if (entry) facts.push(entry)
            }
          } else {
            // Older hubs without `?facts=1`: fall back to the flat attributes.
            for (const [a, v] of Object.entries(row)) {
              if (a === "id" || a.startsWith("@") || !raw(v)) continue
              facts.push({ e: id, a, v })
            }
          }
          for (const item of Array.isArray(row["@links"]) ? row["@links"] : []) {
            const entry = link(item)
            if (entry) links.push(entry)
          }
        }
        const total = Number(body.total ?? rows.length)
        if (rows.length < PAGE || offset + rows.length >= total) break
      }

      const next = new EAVStore()
      if (facts.length) next.addFacts(facts)
      if (links.length) next.addLinks(links)
      this.store = next
      this.ops = start
      this.syncedAt = Date.now()
      this.error = undefined
      log.info("hub graph loaded", {
        url: this.url,
        facts: facts.length,
        links: links.length,
        entities: next.getStats().uniqueEntities,
      })
      // The snapshot is already usable; a failed catch-up must not detach.
      await this.sync().catch((err) => {
        this.error = err instanceof Error ? err.message : String(err)
        log.warn("hub catch-up failed", { url: this.url, error: this.error })
      })
    }

    /** Apply ops written since the cursor; far cheaper than a full snapshot. */
    async sync() {
      if (this.syncing) return this.syncing
      if (this.flushing) return
      this.syncing = (async () => {
        const total = await this.count()
        if (total > this.ops) await this.pull(total)
        this.syncedAt = Date.now()
        this.error = undefined
      })().finally(() => {
        this.syncing = undefined
      })
      return this.syncing
    }

    private async pull(total: number) {
      while (this.ops < total) {
        const res = await this.request(`/ops?full=1&limit=500&offset=${this.ops}`)
        if (!res.ok) throw new Error(`hub ${res.status} on /ops: ${await text(res)}`)
        const body = (await res.json()) as { data?: Array<Record<string, unknown>> }
        const rows = Array.isArray(body.data) ? body.data : []
        if (!rows.length) break
        for (const op of rows) {
          const delFacts = list(op.deleteFacts)
            .map(fact)
            .filter((x): x is Fact => x !== undefined)
          const delLinks = list(op.deleteLinks)
            .map(link)
            .filter((x): x is Link => x !== undefined)
          const addFacts = list(op.facts)
            .map(fact)
            .filter((x): x is Fact => x !== undefined)
          const addLinks = list(op.links)
            .map(link)
            .filter((x): x is Link => x !== undefined)
          // Replay ignores `kind`: deletes first, then adds.
          if (delFacts.length) this.store.deleteFacts(delFacts)
          if (delLinks.length) this.store.deleteLinks(delLinks)
          if (addFacts.length) this.store.addFacts(addFacts)
          if (addLinks.length) this.store.addLinks(addLinks)
        }
        this.ops += rows.length
        if (rows.length < 500) break
      }
    }

    start(env: NodeJS.ProcessEnv = process.env) {
      if (this.timer) return this
      const ms = Number(env.TRELLIS_HUB_REFRESH_MS ?? REFRESH)
      const every = Number.isFinite(ms) && ms >= 1000 ? ms : REFRESH
      this.timer = setInterval(() => {
        void this.sync().catch((err) => {
          this.error = err instanceof Error ? err.message : String(err)
          log.debug("hub refresh failed", { url: this.url, error: this.error })
        })
      }, every)
      this.timer.unref?.()
      return this
    }

    stop() {
      if (this.timer) clearInterval(this.timer)
      this.timer = undefined
      this.queue = []
    }

    assert(facts: Fact[], meta?: Record<string, unknown>) {
      if (!facts.length) return
      this.store.addFacts(facts)
      this.push({ facts }, meta)
    }

    retract(facts: Fact[], meta?: Record<string, unknown>) {
      if (!facts.length) return
      this.store.deleteFacts(facts)
      this.push({ deleteFacts: facts }, meta)
    }

    relate(links: Link[], meta?: Record<string, unknown>) {
      if (!links.length) return
      this.store.addLinks(links)
      this.push({ links }, meta)
    }

    unrelate(links: Link[], meta?: Record<string, unknown>) {
      if (!links.length) return
      this.store.deleteLinks(links)
      this.push({ deleteLinks: links }, meta)
    }

    private push(delta: Delta, meta?: Record<string, unknown>) {
      this.queue.push({ delta, meta })
      if (this.flushing) return
      queueMicrotask(() => {
        void this.flush().catch((err) => {
          this.error = err instanceof Error ? err.message : String(err)
          log.warn("hub write failed", { url: this.url, error: this.error })
        })
      })
    }

    /** Flush queued writes; throws the hub's message so routes can return it. */
    async flush(): Promise<void> {
      if (this.flushing) return this.flushing
      if (!this.queue.length) return
      this.flushing = (async () => {
        while (this.queue.length) {
          const batch = this.queue.splice(0, this.queue.length)
          const meta = batch.find((item) => item.meta)?.meta
          try {
            for (const delta of split(merge(batch.map((item) => item.delta)))) {
              const res = await this.request("/batch", {
                method: "POST",
                body: JSON.stringify({
                  commandId: command(meta),
                  apply: { kind: kind(delta), ...delta },
                }),
              })
              if (!res.ok) throw new Error(`hub ${res.status} on /batch: ${await text(res)}`)
            }
            this.error = undefined
            this.syncedAt = Date.now()
          } catch (err) {
            // Keep the delta queued: the next write or explicit flush retries.
            this.queue.unshift(...batch)
            throw err
          }
        }
      })().finally(() => {
        this.flushing = undefined
      })
      return this.flushing
    }

    status() {
      const stats = this.store.getStats()
      return {
        url: this.url,
        connected: this.syncedAt > 0 && !this.error,
        syncedAt: this.syncedAt ? new Date(this.syncedAt).toISOString() : undefined,
        pending: this.queue.length,
        ops: this.ops,
        error: this.error,
        ...stats,
      }
    }
  }

  function command(meta?: Record<string, unknown>) {
    const session = typeof meta?.sessionID === "string" ? meta.sessionID : undefined
    return `cmd:studio:${session ?? "local"}:${randomUUID()}`
  }

  const RETRY = 30_000
  let current: State | undefined
  let starting: Promise<State | undefined> | undefined
  let failedAt = 0

  export function active() {
    return current
  }

  /** Idempotent: resolve, hydrate once, start refreshing. */
  export async function start(env: NodeJS.ProcessEnv = process.env): Promise<State | undefined> {
    if (current) return current
    if (starting) return starting
    // A down hub should not be dialled on every request; retry at most every 30s.
    if (failedAt && Date.now() - failedAt < RETRY) return undefined
    starting = (async () => {
      const target = Hub.target(env)
      if (!target) return undefined
      const state = new State(target)
      try {
        await state.hydrate()
      } catch (err) {
        failedAt = Date.now()
        log.warn("hub unavailable; using the local workspace graph", {
          url: state.url,
          error: err instanceof Error ? err.message : String(err),
        })
        return undefined
      }
      failedAt = 0
      current = state.start(env)
      log.info("hub attached", { url: current.url })
      return current
    })().finally(() => {
      starting = undefined
    })
    return starting
  }

  export function stop() {
    current?.stop()
    current = undefined
  }

  /** Test seam: forget the singleton so a new target can be attached. */
  export function reset() {
    stop()
    starting = undefined
    failedAt = 0
  }

  /** Await the hub's acknowledgement of queued writes, when a hub is active. */
  export async function flush() {
    await current?.flush()
  }

  export function status() {
    return current?.status()
  }
}
