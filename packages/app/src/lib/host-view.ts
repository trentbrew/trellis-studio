export interface HostLineRange {
  line?: number
  endLine?: number
}

export interface HostViewTarget extends HostLineRange {
  path: string
  mode?: "rich" | "raw"
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|avif)(?:[?#].*)?$/i

export function parseLineHash(fragment: string | undefined): HostLineRange {
  if (!fragment) return {}
  const clean = fragment.startsWith("#") ? fragment.slice(1) : fragment
  const match = clean.match(/^L(\d+)(?:-L?(\d+))?$/i)
  if (!match) return {}
  const line = Number.parseInt(match[1]!, 10)
  const endLine = match[2] ? Number.parseInt(match[2], 10) : undefined
  if (!Number.isFinite(line) || line < 1) return {}
  if (endLine !== undefined && (!Number.isFinite(endLine) || endLine < line)) {
    return { line }
  }
  return endLine !== undefined ? { line, endLine } : { line }
}

export function parseFileUriOrPath(raw: string): HostViewTarget | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (trimmed.startsWith("file://")) {
    try {
      const url = new URL(trimmed)
      const range = parseLineHash(url.hash)
      return {
        path: decodeURIComponent(url.pathname),
        ...range,
      }
    } catch {
      return null
    }
  }

  const hashIdx = trimmed.indexOf("#")
  if (hashIdx > 0) {
    const base = trimmed.slice(0, hashIdx)
    const range = parseLineHash(trimmed.slice(hashIdx))
    if (range.line) return { path: base, ...range }
  }

  return { path: trimmed }
}

export function isMarkdownFile(filePath: string): boolean {
  return /\.(md|markdown|mdx|note)$/i.test(filePath)
}

function rewriteInlineLine(line: string, basePath: string, realBasePath?: string): string {
  // Rewrite markdown images pointing to relative paths so `@opencode-ai/ui` <Markdown> serves them via /host-file/raw.
  let next = line.replace(/!\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g, (full, alt: string, src: string, title = "") => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/host-file\/)/i.test(src)) return full
    if (!IMAGE_EXT_RE.test(src) && !src.includes(".assets/")) return full
    const params = new URLSearchParams({ path: src, base: basePath })
    if (realBasePath && realBasePath !== basePath) params.set("realBase", realBasePath)
    return `![${alt}](/host-file/raw?${params.toString()}${title})`
  })

  // Rewrite Obsidian wikilinks (`[[slug]]` and `[[slug|Label]]`) cleanly outside inline backticks.
  const segments = next.split(/(`[^`]*`)/g)
  for (let i = 0; i < segments.length; i += 2) {
    segments[i] = segments[i]!.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, label?: string) => {
      const cleanTarget = target.trim()
      const display = (label ?? target).trim()
      return `[${display}](wikilink:${encodeURIComponent(cleanTarget)})`
    })
  }
  return segments.join("")
}

/** Transform Obsidian wikilinks and relative `.assets/` images outside fenced code blocks cleanly. */
export function preprocessHostMarkdown(
  markdown: string,
  options: { basePath: string; realBasePath?: string },
): string {
  const lines = markdown.split("\n")
  let activeFence: string | null = null

  const out = lines.map((line) => {
    const trimmed = line.trimStart()
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (!activeFence) {
        activeFence = marker[0]!
      } else if (activeFence === marker[0] && trimmed.startsWith(activeFence.repeat(3))) {
        activeFence = null
      }
      return line
    }
    if (activeFence) return line
    return rewriteInlineLine(line, options.basePath, options.realBasePath)
  })

  return out.join("\n")
}
