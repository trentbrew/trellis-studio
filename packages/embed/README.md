# @opencode-ai/embed — `trellis-embed` v1

postMessage contract between **Studio (host)** and **guest apps** rendered chrome-less in Studio's browser panel (turtlenote, shell-builder, …). Framework-free, zero dependencies.

## Rules

1. **URL is the input.** The guest route decides which entity/view renders. Studio appends `?embed=studio`.
2. **No data crosses the frame.** Host and guest each read the Trellis graph directly.
3. **Down:** `init` / `theme` / `keys`. **Up:** `hello` / `key` / `intent`.
4. **Origins are pinned.** The host accepts only `event.source === frame.contentWindow` *and* `event.origin === guest.origin`. The guest pins the host origin from `init`. Only `hello` is sent to `"*"` (it carries nothing).
5. **Host owns modified chords.** The host sends the chords it reserves (its command keymap + palette); the guest forwards matches and swallows them. Unmodified keys always stay with the guest. The host drops forwarded chords it did not reserve.

## Messages

| Dir | type | payload |
| --- | ---- | ------- |
| ↑ | `hello` | `guest`, `features?` — sent on boot, retried until `init` |
| ↓ | `init` | `host`, `theme`, `keys` |
| ↓ | `theme` | `theme: { mode, id?, vars? }` — `vars` are host CSS tokens without `--` |
| ↓ | `keys` | `keys: Chord[]` |
| ↑ | `key` | `chord` — replayed on the host keymap |
| ↑ | `intent` | `open {ref}` · `navigate {url}` · `title {title}` · `close` |

All messages carry `protocol: "trellis-embed", v: 1`.

## Host (Studio)

Guests are registered in `packages/app/src/lib/embed.ts` (`turtlenote` → `:3456`, `shell-builder` → `:5555`). Add or override them with `VITE_EMBED_GUESTS='[{"id":"x","origin":"http://localhost:1234"}]'`. `browser-panel.tsx` binds any tab whose origin matches a guest:

- `open` → `openEntityRef` (wiki-link / entity / `file:` routing)
- `navigate` → new browser tab
- `title` → tab label
- `close` → close tab

## Guest

Depend on it by path until it's published (the same pattern as turtlenote ADR 0004):

```jsonc
"@opencode-ai/embed": "file:../trellis-studio/packages/embed"
```

Boot once, client side only:

```ts
import { connect, embedded } from "@opencode-ai/embed"

const mode = embedded() // "studio" | "unknown" | undefined
if (mode) {
  const studio = connect({ guest: "turtlenote" })
  // hide app chrome when `mode` is set
  // wiki-link click → studio.intent({ kind: "open", ref: "TRL-5" })
  // route change  → studio.intent({ kind: "title", title: document.title })
}
```

`connect` applies the host theme to `<html>` by default: `data-color-scheme`, `color-scheme`, and `--embed-<token>` vars. Map the ones you care about in guest CSS, for example `--background: var(--embed-background-base, var(--background))`. Pass `apply: false` to handle `onTheme` yourself.
