import { keys, type Chord, type Guest, type Theme } from "@opencode-ai/embed"
import { parseKeybind, type CommandOption } from "@/context/command"

export const HOST = "studio"

const defaults: Guest[] = [
  { id: "turtlenote", name: "turtlenote", origin: "http://localhost:3456" },
  { id: "shell-builder", name: "shell-builder", origin: "http://localhost:5555" },
]

const extra = (): Guest[] => {
  const raw = import.meta.env.VITE_EMBED_GUESTS as string | undefined
  if (!raw) return []
  try {
    const list = JSON.parse(raw) as unknown
    if (!Array.isArray(list)) return []
    return list.filter(
      (g): g is Guest => typeof g?.id === "string" && typeof g?.origin === "string" && URL.canParse(g.origin),
    )
  } catch {
    return []
  }
}

/** Registered guests. `VITE_EMBED_GUESTS='[{"id":"x","origin":"http://localhost:1234"}]'` adds or overrides by id. */
export const GUESTS: Guest[] = (() => {
  const list = extra()
  return [...list, ...defaults.filter((d) => !list.some((g) => g.id === d.id))]
})()

/** Current theme tokens, read from the `oc-theme` style element the ThemeProvider writes. */
export function theme(mode: "light" | "dark", id?: string): Theme {
  const css = typeof document === "undefined" ? "" : (document.getElementById("oc-theme")?.textContent ?? "")
  const vars: Record<string, string> = {}
  for (const m of css.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) vars[m[1]!] = m[2]!.trim()
  return { mode, id, vars }
}

/** Modified chords bound to enabled commands, plus the palette chord. */
export function chords(options: CommandOption[], palette: string): Chord[] {
  const list = options
    .filter((o) => o.keybind && !o.disabled)
    .flatMap((o) => parseKeybind(o.keybind!))
    .concat(parseKeybind(palette))
  return keys.reserve(list)
}

/** Replay a forwarded chord on the host document so the command keymap handles it. */
export function replay(c: Chord) {
  const key = c.key === "space" ? " " : c.key === "comma" ? "," : c.key === "plus" ? "+" : c.key
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      ctrlKey: c.ctrl,
      metaKey: c.meta,
      shiftKey: c.shift,
      altKey: c.alt,
      bubbles: true,
      cancelable: true,
    }),
  )
}

/** Call `cb` whenever the ThemeProvider rewrites its `oc-theme` style element. Returns a disposer. */
export function watch(cb: () => void) {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") return () => {}
  const obs = new MutationObserver((list) => {
    if (list.some((m) => (m.target as Element).id === "oc-theme" || m.target.parentElement?.id === "oc-theme")) cb()
  })
  obs.observe(document.head, { childList: true, subtree: true, characterData: true })
  return () => obs.disconnect()
}
