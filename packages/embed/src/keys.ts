import type { Chord } from "./protocol"

/** Mirrors Studio's command keymap normalization (context/command.tsx). */
export function normalize(key: string) {
  if (key === ",") return "comma"
  if (key === "+") return "plus"
  if (key === " ") return "space"
  return key.toLowerCase()
}

type KeyLike = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">

export function fromEvent(event: KeyLike): Chord {
  return {
    key: normalize(event.key),
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    shift: event.shiftKey,
    alt: event.altKey,
  }
}

export function sig(c: Chord) {
  const mask = (c.ctrl ? 1 : 0) | (c.meta ? 2 : 0) | (c.shift ? 4 : 0) | (c.alt ? 8 : 0)
  return `${c.key}:${mask}`
}

/** Only modified chords are reservable; plain keys always belong to the focused guest. */
export function modified(c: Chord) {
  return c.ctrl || c.meta || c.alt
}

/** Dedupe, drop unmodified chords. */
export function reserve(list: Chord[]) {
  const seen = new Map<string, Chord>()
  for (const c of list) {
    if (!c.key || !modified(c)) continue
    seen.set(sig(c), c)
  }
  return [...seen.values()]
}
