import { describe, expect, test } from "bun:test"
import { parse, wrap, type Chord } from "./protocol"
import { fromEvent, reserve, sig } from "./keys"
import { embed, match } from "./registry"
import { host } from "./host"

const alt = (key: string): Chord => ({ key, ctrl: false, meta: false, shift: false, alt: true })

describe("parse", () => {
  test("accepts well-formed messages", () => {
    expect(parse(wrap({ type: "hello", guest: "turtlenote" }))?.type).toBe("hello")
    expect(parse(wrap({ type: "intent", intent: { kind: "open", ref: "TRL-5" } }))?.type).toBe("intent")
    expect(parse(wrap({ type: "init", host: "studio", theme: { mode: "dark" }, keys: [alt("/")] }))?.type).toBe("init")
  })

  test("rejects foreign, versioned, and malformed data", () => {
    expect(parse({ type: "hello", guest: "x" })).toBeUndefined()
    expect(parse({ ...wrap({ type: "hello", guest: "x" }), v: 2 })).toBeUndefined()
    expect(parse(wrap({ type: "intent", intent: { kind: "open", ref: "  " } }))).toBeUndefined()
    expect(parse(wrap({ type: "intent", intent: { kind: "exec" } as never }))).toBeUndefined()
    expect(parse(wrap({ type: "theme", theme: { mode: "blue" } as never }))).toBeUndefined()
    expect(parse(wrap({ type: "theme", theme: { mode: "dark", vars: { a: 1 } } as never }))).toBeUndefined()
    expect(parse("trellis-embed")).toBeUndefined()
  })
})

describe("keys", () => {
  test("normalizes like studio's keymap", () => {
    const c = fromEvent({ key: " ", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })
    expect(c.key).toBe("space")
    expect(sig(c)).toBe("space:1")
  })

  test("reserve drops unmodified chords and dupes", () => {
    const plain = { ...alt("k"), alt: false }
    expect(reserve([alt("/"), alt("/"), plain]).map(sig)).toEqual(["/:8"])
  })
})

describe("registry", () => {
  const guests = [{ id: "turtlenote", origin: "http://localhost:3456" }]

  test("matches by exact origin", () => {
    expect(match("http://localhost:3456/w/home?x=1", guests)?.id).toBe("turtlenote")
    expect(match("http://localhost:3457/", guests)).toBeUndefined()
    expect(match("https://localhost:3456/", guests)).toBeUndefined()
    expect(match("not a url", guests)).toBeUndefined()
  })

  test("embed appends the param once", () => {
    const once = embed("http://localhost:3456/w?a=1", "studio")
    expect(embed(once, "studio")).toBe("http://localhost:3456/w?a=1&embed=studio")
  })
})

describe("host", () => {
  const setup = () => {
    const win = new EventTarget() as unknown as Window
    const sent: unknown[] = []
    const child = { postMessage: (msg: unknown) => sent.push(msg) }
    const frame = { contentWindow: child } as unknown as HTMLIFrameElement
    const got = { keys: [] as Chord[], intents: [] as unknown[] }
    const h = host({
      host: "studio",
      guest: { id: "turtlenote", origin: "http://localhost:3456" },
      frame: () => frame,
      theme: () => ({ mode: "dark" }),
      keys: () => [alt("/")],
      onKey: (c) => got.keys.push(c),
      onIntent: (i) => got.intents.push(i),
      win,
    })
    const deliver = (data: unknown, origin = "http://localhost:3456", source: unknown = child) =>
      win.dispatchEvent(Object.assign(new Event("message"), { data, origin, source }))
    return { h, sent, got, deliver }
  }

  test("hello triggers init; reserved keys and intents flow up", () => {
    const s = setup()
    s.deliver(wrap({ type: "hello", guest: "turtlenote" }))
    expect(s.h.ready()).toBe(true)
    expect((s.sent[0] as { type: string }).type).toBe("init")

    s.deliver(wrap({ type: "key", chord: alt("/") }))
    s.deliver(wrap({ type: "key", chord: alt("q") }))
    s.deliver(wrap({ type: "intent", intent: { kind: "open", ref: "TRL-5" } }))
    expect(s.got.keys.map(sig)).toEqual(["/:8"])
    expect(s.got.intents).toEqual([{ kind: "open", ref: "TRL-5" }])
  })

  test("ignores wrong origin, wrong source, and pre-hello traffic", () => {
    const s = setup()
    s.deliver(wrap({ type: "intent", intent: { kind: "close" } }))
    s.deliver(wrap({ type: "hello", guest: "x" }), "http://evil.test")
    s.deliver(wrap({ type: "hello", guest: "x" }), "http://localhost:3456", {})
    expect(s.h.ready()).toBe(false)
    expect(s.got.intents).toEqual([])
    expect(s.sent).toEqual([])
  })
})
