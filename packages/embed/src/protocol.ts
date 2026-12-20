/**
 * trellis-embed v1 — the postMessage contract between Studio (host) and an
 * embedded guest app rendered chrome-less in an iframe.
 *
 * Rules:
 *  - The URL is the input: the guest route says which entity/view to show.
 *  - Data never crosses the frame. Host and guest each read the Trellis graph.
 *  - Host → guest: theme and reserved key chords.
 *  - Guest → host: forwarded chords and intents.
 *  - The guest learns the host origin from `init`; the host only accepts
 *    messages from the registered guest origin and the frame's own window.
 */

export const PROTOCOL = "trellis-embed"
export const VERSION = 1
/** Query param a host appends so the guest boots in chrome-less embed mode. */
export const PARAM = "embed"

export type Mode = "light" | "dark"

export type Theme = {
  mode: Mode
  /** Host theme id, informational. */
  id?: string
  /** Host CSS custom properties without the leading `--`, e.g. `{ "background-base": "#111" }`. */
  vars?: Record<string, string>
}

/** Same shape as Studio's parsed Keybind. `key` is normalized (see keys.ts). */
export type Chord = {
  key: string
  ctrl: boolean
  meta: boolean
  shift: boolean
  alt: boolean
}

export type Intent =
  /** Open an entity in the host: entity id, wiki-link target, or `file:path`. */
  | { kind: "open"; ref: string }
  /** Open a URL in a new host browser tab. */
  | { kind: "navigate"; url: string }
  /** Label for the host tab/pane. */
  | { kind: "title"; title: string }
  /** Dismiss the pane or overlay hosting the guest. */
  | { kind: "close" }

export type HostMessage =
  | { type: "init"; host: string; theme: Theme; keys: Chord[] }
  | { type: "theme"; theme: Theme }
  | { type: "keys"; keys: Chord[] }

export type GuestMessage =
  | { type: "hello"; guest: string; features?: string[] }
  | { type: "key"; chord: Chord }
  | { type: "intent"; intent: Intent }

export type Message = HostMessage | GuestMessage

export type Envelope<T extends Message = Message> = T & { protocol: typeof PROTOCOL; v: typeof VERSION }

export function wrap<T extends Message>(msg: T): Envelope<T> {
  return { ...msg, protocol: PROTOCOL, v: VERSION }
}

const obj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x)
const str = (x: unknown): x is string => typeof x === "string"
const bool = (x: unknown): x is boolean => typeof x === "boolean"

export function chord(x: unknown): x is Chord {
  return obj(x) && str(x.key) && x.key.length > 0 && bool(x.ctrl) && bool(x.meta) && bool(x.shift) && bool(x.alt)
}

export function theme(x: unknown): x is Theme {
  if (!obj(x)) return false
  if (x.mode !== "light" && x.mode !== "dark") return false
  if (x.id !== undefined && !str(x.id)) return false
  if (x.vars === undefined) return true
  return obj(x.vars) && Object.values(x.vars).every(str)
}

export function intent(x: unknown): x is Intent {
  if (!obj(x)) return false
  if (x.kind === "open") return str(x.ref) && x.ref.trim().length > 0
  if (x.kind === "navigate") return str(x.url) && x.url.length > 0
  if (x.kind === "title") return str(x.title)
  return x.kind === "close"
}

const keys = (x: unknown): x is Chord[] => Array.isArray(x) && x.every(chord)

/** Validate untrusted `event.data`. Returns undefined for anything not a well-formed v1 message. */
export function parse(data: unknown): Envelope | undefined {
  if (!obj(data) || data.protocol !== PROTOCOL || data.v !== VERSION) return
  const msg = data as Record<string, unknown>
  switch (msg.type) {
    case "init":
      return str(msg.host) && theme(msg.theme) && keys(msg.keys) ? (data as Envelope) : undefined
    case "theme":
      return theme(msg.theme) ? (data as Envelope) : undefined
    case "keys":
      return keys(msg.keys) ? (data as Envelope) : undefined
    case "hello":
      if (!str(msg.guest)) return
      if (msg.features !== undefined && !(Array.isArray(msg.features) && msg.features.every(str))) return
      return data as Envelope
    case "key":
      return chord(msg.chord) ? (data as Envelope) : undefined
    case "intent":
      return intent(msg.intent) ? (data as Envelope) : undefined
  }
}
