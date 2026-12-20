import { fromEvent, sig } from "./keys"
import { PARAM, parse, wrap, type GuestMessage, type Intent, type Theme } from "./protocol"

export type GuestOpts = {
  /** Guest id, matching the host registry, e.g. "turtlenote". */
  guest: string
  features?: string[]
  onInit?: (host: string, theme: Theme) => void
  onTheme?: (theme: Theme) => void
  /** Apply host theme to `documentElement` (data-color-scheme + `--embed-*` vars). Default true. */
  apply?: boolean
  win?: Window
}

export type GuestHandle = {
  /** Host name once init arrived. */
  host: () => string | undefined
  /** Send an intent; queued until init arrives. */
  intent: (intent: Intent) => void
  dispose: () => void
}

/** Host name from `?embed=<host>`, or undefined when not embedded. */
export function embedded(win: Window = window) {
  const param = new URLSearchParams(win.location.search).get(PARAM)
  if (param) return param
  try {
    if (win.self !== win.top) return "unknown"
  } catch {
    return "unknown"
  }
}

export function apply(theme: Theme, doc: Document = document) {
  const root = doc.documentElement
  root.dataset.colorScheme = theme.mode
  root.style.colorScheme = theme.mode
  for (const [k, v] of Object.entries(theme.vars ?? {})) root.style.setProperty(`--embed-${k}`, v)
}

/**
 * Guest side of trellis-embed. Call once at app boot when `embedded()` is truthy.
 * Forwards host-reserved chords upward and lets the app send intents.
 */
export function connect(opts: GuestOpts): GuestHandle {
  const win = opts.win ?? window
  const parent = win.parent
  const state = {
    origin: undefined as string | undefined,
    host: undefined as string | undefined,
    keys: new Set<string>(),
    queue: [] as Intent[],
  }

  const post = (msg: GuestMessage, origin: string) => parent.postMessage(wrap(msg), origin)

  const theme = (t: Theme) => {
    if (opts.apply !== false) apply(t, win.document)
    opts.onTheme?.(t)
  }

  const listener = (event: MessageEvent) => {
    if (event.source !== parent) return
    if (state.origin && event.origin !== state.origin) return
    const msg = parse(event.data)
    if (!msg) return
    if (msg.type === "init") {
      state.origin = event.origin
      state.host = msg.host
      state.keys = new Set(msg.keys.map(sig))
      if (opts.apply !== false) apply(msg.theme, win.document)
      opts.onInit?.(msg.host, msg.theme)
      for (const i of state.queue.splice(0)) post({ type: "intent", intent: i }, event.origin)
      return
    }
    if (!state.origin) return
    if (msg.type === "theme") theme(msg.theme)
    if (msg.type === "keys") state.keys = new Set(msg.keys.map(sig))
  }

  const keydown = (event: KeyboardEvent) => {
    if (!state.origin || event.repeat) return
    const c = fromEvent(event)
    if (!state.keys.has(sig(c))) return
    event.preventDefault()
    event.stopImmediatePropagation()
    post({ type: "key", chord: c }, state.origin)
  }

  win.addEventListener("message", listener)
  win.addEventListener("keydown", keydown, true)

  // Hello carries nothing sensitive, so "*" is fine; everything after init is origin-pinned.
  // Retry briefly in case the host listener mounts after we boot.
  const hello = () => post({ type: "hello", guest: opts.guest, features: opts.features }, "*")
  hello()
  const tries = { n: 0 }
  const timer = win.setInterval(() => {
    if (state.origin || ++tries.n > 10) return win.clearInterval(timer)
    hello()
  }, 500)

  return {
    host: () => state.host,
    intent: (i) => {
      if (!state.origin) {
        state.queue.push(i)
        return
      }
      post({ type: "intent", intent: i }, state.origin)
    },
    dispose: () => {
      win.clearInterval(timer)
      win.removeEventListener("message", listener)
      win.removeEventListener("keydown", keydown, true)
    },
  }
}
