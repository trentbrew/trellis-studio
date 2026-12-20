import { sig, reserve } from "./keys"
import { parse, wrap, type Chord, type HostMessage, type Intent, type Theme } from "./protocol"
import type { Guest } from "./registry"

export type HostOpts = {
  /** Host name sent in `init`, e.g. "studio". */
  host: string
  guest: Guest
  frame: () => HTMLIFrameElement | null | undefined
  theme: () => Theme
  /** Host chords the guest must forward. Unmodified chords are dropped. */
  keys: () => Chord[]
  onKey: (chord: Chord) => void
  onIntent: (intent: Intent) => void
  onHello?: (guest: string, features: string[]) => void
  win?: Window
}

export type Host = {
  /** True once the guest said hello and received init. */
  ready: () => boolean
  theme: (theme: Theme) => void
  keys: (keys: Chord[]) => void
  dispose: () => void
}

/**
 * Bind one iframe to one registered guest. Messages are accepted only when
 * `event.source` is the frame's window AND `event.origin` is the guest origin.
 */
export function host(opts: HostOpts): Host {
  const win = opts.win ?? window
  const origin = new URL(opts.guest.origin).origin
  const state = { ready: false, keys: new Set<string>() }

  const send = (msg: HostMessage) => {
    const target = opts.frame()?.contentWindow
    if (!target || !state.ready) return
    target.postMessage(wrap(msg), origin)
  }

  const arm = (list: Chord[]) => {
    const next = reserve(list)
    state.keys = new Set(next.map(sig))
    return next
  }

  const listener = (event: MessageEvent) => {
    const target = opts.frame()?.contentWindow
    if (!target || event.source !== target) return
    if (event.origin !== origin) return
    const msg = parse(event.data)
    if (!msg) return
    if (msg.type === "hello") {
      // Guest (re)loaded: (re)send init.
      state.ready = true
      opts.onHello?.(msg.guest, msg.features ?? [])
      send({ type: "init", host: opts.host, theme: opts.theme(), keys: arm(opts.keys()) })
      return
    }
    if (!state.ready) return
    if (msg.type === "key") {
      // Only chords the host actually reserved; a guest cannot inject arbitrary keys.
      if (state.keys.has(sig(msg.chord))) opts.onKey(msg.chord)
      return
    }
    if (msg.type === "intent") opts.onIntent(msg.intent)
  }

  win.addEventListener("message", listener)

  return {
    ready: () => state.ready,
    theme: (theme) => send({ type: "theme", theme }),
    keys: (list) => send({ type: "keys", keys: arm(list) }),
    dispose: () => {
      win.removeEventListener("message", listener)
      state.ready = false
    },
  }
}
