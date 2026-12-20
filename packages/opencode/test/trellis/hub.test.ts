import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Hub } from "../../src/trellis/hub"
import { Trellis } from "../../src/trellis"

type Fact = { e: string; a: string; v: string | number | boolean }
type Link = { e1: string; a: string; e2: string }
type Op = { kind: string; facts?: Fact[]; deleteFacts?: Fact[]; links?: Link[]; deleteLinks?: Link[] }

const initial = () => ({
  facts: [
    { e: "page:one", a: "type", v: "Page" },
    { e: "page:one", a: "title", v: "First" },
    { e: "page:two", a: "type", v: "Page" },
    { e: "page:two", a: "title", v: "Second" },
  ] as Fact[],
  links: [{ e1: "page:one", a: "mentions", e2: "page:two" }] as Link[],
  ops: [] as Op[],
})

const env = (url: string): NodeJS.ProcessEnv => ({
  ...process.env,
  NODE_ENV: "test",
  TRELLIS_HUB_TEST: "1",
  TRELLIS_HUB_DISABLED: "0",
  TRELLIS_HUB_URL: url,
  TRELLIS_HUB_API_KEY: "spk_test",
})

describe("global hub", () => {
  let server: ReturnType<typeof Bun.serve>
  let state: ReturnType<typeof initial>
  let batches: Array<Record<string, any>>
  let auth: string | null

  const apply = (op: Op) => {
    for (const f of op.deleteFacts ?? []) {
      state.facts = state.facts.filter((x) => !(x.e === f.e && x.a === f.a && x.v === f.v))
    }
    for (const f of op.facts ?? []) state.facts.push(f)
    for (const l of op.deleteLinks ?? []) {
      state.links = state.links.filter((x) => !(x.e1 === l.e1 && x.a === l.a && x.e2 === l.e2))
    }
    for (const l of op.links ?? []) state.links.push(l)
    state.ops.push(op)
  }

  beforeEach(() => {
    state = initial()
    batches = []
    auth = null
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        auth = req.headers.get("authorization")

        if (req.method === "GET" && url.pathname === "/entities") {
          const ids = [...new Set(state.facts.map((f) => f.e))]
          const data = ids.map((id) => {
            const facts = state.facts.filter((f) => f.e === id)
            const flat = Object.fromEntries(facts.map((f) => [f.a, f.v]))
            return {
              id,
              ...flat,
              "@facts": facts,
              "@links": state.links.filter((l) => l.e1 === id || l.e2 === id),
            }
          })
          return Response.json({ data, total: data.length, limit: 1000, offset: 0 })
        }

        if (req.method === "GET" && url.pathname === "/ops") {
          const offset = Number(url.searchParams.get("offset") ?? 0)
          const limit = Number(url.searchParams.get("limit") ?? 100)
          const data = state.ops.slice(offset, offset + limit)
          return Response.json({ data, total: state.ops.length, limit, offset })
        }

        if (req.method === "POST" && url.pathname === "/batch") {
          const body = (await req.json()) as Record<string, any>
          batches.push(body)
          const op = body.apply ?? {}
          apply(op)
          return Response.json({ op: "trellis:op:test", commandId: body.commandId }, { status: 201 })
        }

        return new Response("not found", { status: 404 })
      },
    })
    Hub.reset()
  })

  afterEach(() => {
    Hub.reset()
    server.stop(true)
  })

  test("hydrates the graph from GET /entities", async () => {
    const hub = await Hub.start(env(`http://127.0.0.1:${server.port}`))
    expect(hub?.url).toBe(`http://127.0.0.1:${server.port}`)
    expect(auth).toBe("Bearer spk_test")

    expect(Trellis.storeEntities(undefined, { type: "Page", limit: 10 })).toEqual([
      { id: "page:one", type: "Page", label: "First" },
      { id: "page:two", type: "Page", label: "Second" },
    ])
    expect(Trellis.storeEntity("page:one")?.links).toEqual([{ e1: "page:one", a: "mentions", e2: "page:two" }])
    expect(Trellis.storeStats()?.uniqueEntities).toBe(2)
    expect(Trellis.storeCatalog().some((entry) => entry.attribute === "title")).toBe(true)
  })

  test("picks up ops written by another process", async () => {
    await Hub.start(env(`http://127.0.0.1:${server.port}`))
    expect(Trellis.storeEntity("page:three")).toBeUndefined()

    // Another hub client (turtle-graphd, a connector, another Studio) writes.
    apply({
      kind: "addFacts",
      facts: [
        { e: "page:three", a: "type", v: "Page" },
        { e: "page:three", a: "title", v: "Third" },
      ],
    })
    apply({ kind: "deleteFacts", deleteFacts: [{ e: "page:two", a: "title", v: "Second" }] })

    await Hub.active()!.sync()

    expect(Trellis.storeEntity("page:three")?.facts).toHaveLength(2)
    expect(Trellis.storeEntity("page:two")?.facts).toEqual([{ e: "page:two", a: "type", v: "Page" }])
  })

  test("queues writes as one apply op and flushes them", async () => {
    await Hub.start(env(`http://127.0.0.1:${server.port}`))

    Trellis.storeAssert([
      { e: "page:three", a: "type", v: "Page" },
      { e: "page:three", a: "title", v: "Third" },
    ])
    Trellis.storeRetract([{ e: "page:two", a: "title", v: "Second" }])
    Trellis.storeLink([{ e1: "page:one", a: "relates", e2: "page:three" }])

    // The mirror is optimistic, so reads see the write before the hub ack.
    expect(Trellis.storeEntity("page:three")?.facts).toHaveLength(2)

    await Trellis.flush()

    expect(batches).toHaveLength(1)
    expect(batches[0].commandId).toStartWith("cmd:studio:")
    expect(batches[0].apply.kind).toBe("addFacts")
    expect(batches[0].apply.facts).toContainEqual({ e: "page:three", a: "title", v: "Third" })
    expect(batches[0].apply.deleteFacts).toContainEqual({ e: "page:two", a: "title", v: "Second" })
    expect(batches[0].apply.links).toContainEqual({ e1: "page:one", a: "relates", e2: "page:three" })

    const stats = Trellis.hubStatus()
    expect(stats?.attached).toBe(true)
    expect(stats?.pending).toBe(0)
  })

  test("surfaces a hub rejection without dropping the write", async () => {
    server.stop(true)
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (req.method === "GET" && url.pathname === "/ops") return Response.json({ data: [], total: 0 })
        if (req.method === "GET") return Response.json({ data: [], total: 0 })
        return Response.json({ error: "schema refused" }, { status: 422 })
      },
    })
    Hub.reset()

    await Hub.start(env(`http://127.0.0.1:${server.port}`))
    Trellis.storeAssert([{ e: "page:bad", a: "type", v: "Page" }])

    await expect(Trellis.flush()).rejects.toThrow(/schema refused/)
    expect(Trellis.hubStatus()?.pending).toBe(1)
  })
})
