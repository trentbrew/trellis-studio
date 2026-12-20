import { createEffect, createMemo, createResource, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import { Dynamic } from "solid-js/web"
import { useSearchParams } from "@solidjs/router"
import { DataProvider } from "@opencode-ai/ui/context"
import { useFileComponent } from "@opencode-ai/ui/context/file"
import { Icon } from "@opencode-ai/ui/icon"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Markdown } from "@opencode-ai/ui/markdown"
import { ScrollView } from "@opencode-ai/ui/scroll-view"
import type { SelectedLineRange } from "@/context/file"
import { useGlobalSDK } from "@/context/global-sdk"
import { isMarkdownFile, parseFileUriOrPath, preprocessHostMarkdown, type HostViewTarget } from "@/lib/host-view"

interface HostFileResponse {
  path: string
  realPath: string
  name: string
  readonly: boolean
  kind: "text" | "image" | "pdf" | "binary" | "directory"
  mimeType?: string
  size?: number
  content?: string
  entries?: Array<{ name: string; path: string; isDirectory: boolean }>
}

const EMPTY_DATA = {
  session: [],
  session_status: {},
  session_diff: {},
  message: {},
  part: {},
}

export default function ViewPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const globalSDK = useGlobalSDK()
  const FileViewer = useFileComponent()

  const serverUrl = createMemo(() => {
    const override = typeof searchParams.server === "string" ? searchParams.server : undefined
    return (override || globalSDK.url || "http://127.0.0.1:4096").replace(/\/$/, "")
  })

  const initialTarget = (): HostViewTarget => ({
    path: typeof searchParams.path === "string" ? searchParams.path : "",
    line: typeof searchParams.line === "string" && Number(searchParams.line) > 0 ? Number(searchParams.line) : undefined,
    endLine: typeof searchParams.end === "string" && Number(searchParams.end) > 0 ? Number(searchParams.end) : undefined,
    mode: searchParams.mode === "raw" ? "raw" : searchParams.mode === "rich" ? "rich" : undefined,
  })

  const [history, setHistory] = createSignal<HostViewTarget[]>(initialTarget().path ? [initialTarget()] : [])
  const [histIdx, setHistIdx] = createSignal(initialTarget().path ? 0 : -1)
  const [modeOverride, setModeOverride] = createSignal<"rich" | "raw" | null>(initialTarget().mode ?? null)

  const currentTarget = createMemo<HostViewTarget | null>(() => {
    const idx = histIdx()
    const list = history()
    return idx >= 0 && idx < list.length ? list[idx]! : null
  })

  const syncUrlParams = (target: HostViewTarget) => {
    setSearchParams(
      {
        path: target.path,
        line: target.line ? String(target.line) : undefined,
        end: target.endLine ? String(target.endLine) : undefined,
        mode: target.mode,
      },
      { replace: true },
    )
  }

  const navigateTo = (target: HostViewTarget) => {
    if (!target.path) return
    const nextList = history().slice(0, histIdx() + 1)
    nextList.push(target)
    setHistory(nextList)
    setHistIdx(nextList.length - 1)
    setModeOverride(target.mode ?? null)
    syncUrlParams(target)
  }

  const stepHistory = (delta: -1 | 1) => {
    const next = histIdx() + delta
    const list = history()
    if (next < 0 || next >= list.length) return
    setHistIdx(next)
    setModeOverride(list[next]?.mode ?? null)
    syncUrlParams(list[next]!)
  }

  const [fileData, { refetch }] = createResource(
    () => {
      const target = currentTarget()
      return target ? { url: serverUrl(), path: target.path } : null
    },
    async (req): Promise<HostFileResponse> => {
      const res = await fetch(`${req.url}/host-file/content?path=${encodeURIComponent(req.path)}`)
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error || `Failed to read ${req.path} (${res.status})`)
      }
      return (await res.json()) as HostFileResponse
    },
  )

  // Live SSE listener: subsequent clicked links swap content in this single window.
  onMount(() => {
    const es = new EventSource(`${serverUrl()}/host-file/events`)
    let lastSeq = -1

    es.addEventListener("connected", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as {
          latest?: { seq: number; path: string; line?: number; endLine?: number; mode?: "rich" | "raw" } | null
        }
        if (parsed.latest) lastSeq = parsed.latest.seq
        if (!currentTarget() && parsed.latest) {
          navigateTo(parsed.latest)
        }
      } catch {}
    })

    es.addEventListener("open", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as {
          seq: number
          path: string
          line?: number
          endLine?: number
          mode?: "rich" | "raw"
        }
        if (parsed.seq <= lastSeq) return
        lastSeq = parsed.seq
        navigateTo({ path: parsed.path, line: parsed.line, endLine: parsed.endLine, mode: parsed.mode })
        window.focus()
      } catch {}
    })

    onCleanup(() => es.close())
  })

  createEffect(() => {
    const target = currentTarget()
    const name = fileData()?.name || target?.path.split("/").pop() || "Viewer"
    document.title = `Turtle File View — ${name}`
  })

  const effectiveMode = createMemo<"rich" | "raw">(() => {
    const target = currentTarget()
    const data = fileData()
    if (!target || !data) return "raw"
    const isMd = isMarkdownFile(data.path)
    if (!isMd) return "raw"
    const explicit = modeOverride()
    if (explicit) return explicit
    return target.line ? "raw" : "rich"
  })

  const selectedLines = createMemo<SelectedLineRange | null>(() => {
    const target = currentTarget()
    if (!target?.line) return null
    return { start: target.line, end: target.endLine ?? target.line }
  })

  const renderedMarkdown = createMemo(() => {
    const data = fileData()
    if (!data || data.kind !== "text" || typeof data.content !== "string") return ""
    return preprocessHostMarkdown(data.content, {
      basePath: data.path,
      realBasePath: data.realPath,
    })
  })

  let codeHost: HTMLDivElement | undefined

  const scrollSelectedLineIntoView = () => {
    const range = selectedLines()
    if (!range || !codeHost) return
    const selector = `[data-line="${range.start}"]`
    requestAnimationFrame(() => {
      const container = codeHost?.querySelector("diffs-container") as HTMLElement | null
      const hit =
        container?.shadowRoot?.querySelector(selector) ??
        container?.querySelector(selector) ??
        codeHost?.querySelector(selector)
      if (hit instanceof HTMLElement) {
        hit.scrollIntoView({ block: "center", behavior: "auto" })
      }
    })
  }

  const handleLinkClick = async (href: string) => {
    const data = fileData()
    if (!href) return

    if (/^https?:\/\//i.test(href)) {
      window.open(href, "_blank", "noopener,noreferrer")
      return
    }

    if (href.startsWith("wikilink:")) {
      const rawTarget = decodeURIComponent(href.slice("wikilink:".length))
      const [slug, frag] = rawTarget.split("#")
      const params = new URLSearchParams({ target: slug ?? rawTarget })
      if (data?.path) params.set("base", data.path)
      const res = await fetch(`${serverUrl()}/host-file/resolve-wikilink?${params.toString()}`)
      if (res.ok) {
        const json = (await res.json()) as { path: string }
        const parsed = frag ? parseFileUriOrPath(`#${frag}`) : null
        navigateTo({ path: json.path, line: parsed?.line, endLine: parsed?.endLine })
      }
      return
    }

    if (href.startsWith("file://")) {
      const parsed = parseFileUriOrPath(href)
      if (parsed) navigateTo(parsed)
      return
    }

    if (!href.startsWith("#") && data) {
      const parsed = parseFileUriOrPath(href)
      const params = new URLSearchParams({
        href: parsed?.path ?? href,
        base: data.path,
      })
      if (data.realPath && data.realPath !== data.path) {
        params.set("realBase", data.realPath)
      }
      const res = await fetch(`${serverUrl()}/host-file/resolve-link?${params.toString()}`)
      if (res.ok) {
        const json = (await res.json()) as { path: string }
        navigateTo({ path: json.path, line: parsed?.line, endLine: parsed?.endLine })
      }
    }
  }

  const openInEditor = async () => {
    const data = fileData()
    if (!data || data.readonly) return
    await fetch(`${serverUrl()}/host-file/open-editor`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: data.realPath || data.path }),
    })
  }

  return (
    <div class="flex h-screen w-screen flex-col overflow-hidden bg-background-base text-text-base">
      <header class="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border-weaker-base bg-surface-base px-3">
        <div class="flex min-w-0 items-center gap-1.5">
          <IconButton
            icon="chevron-left"
            variant="ghost"
            size="small"
            disabled={histIdx() <= 0}
            aria-label="Back"
            onClick={() => stepHistory(-1)}
          />
          <IconButton
            icon="chevron-right"
            variant="ghost"
            size="small"
            disabled={histIdx() >= history().length - 1}
            aria-label="Forward"
            onClick={() => stepHistory(1)}
          />
          <div class="flex min-w-0 items-center gap-2 pl-1">
            <span class="truncate text-13-medium text-text-strong">
              {fileData()?.name ?? currentTarget()?.path.split("/").pop() ?? "No file selected"}
            </span>
            <Show when={fileData()?.readonly}>
              <span class="shrink-0 rounded border border-border-weaker-base bg-surface-raised-base px-1.5 py-0.5 text-11-regular text-text-weak">
                Read-only
              </span>
            </Show>
            <Show when={selectedLines()}>
              {(range) => (
                <span class="shrink-0 font-mono text-11-regular text-text-weak">
                  L{range().start}
                  {range().end !== range().start ? `–L${range().end}` : ""}
                </span>
              )}
            </Show>
          </div>
        </div>

        <div class="hidden min-w-0 flex-1 truncate px-2 text-center font-mono text-11-regular text-text-weaker md:block">
          {fileData()?.path ?? currentTarget()?.path}
        </div>

        <div class="flex shrink-0 items-center gap-1.5">
          <Show when={fileData() && isMarkdownFile(fileData()!.path) && fileData()!.kind === "text"}>
            <div class="flex items-center overflow-hidden rounded-md border border-border-weaker-base">
              <button
                type="button"
                class={`flex h-7 items-center gap-1 px-2 text-12-regular transition-colors ${effectiveMode() === "rich" ? "bg-surface-raised-base text-text-strong" : "text-text-weak hover:text-text-base"}`}
                onClick={() => setModeOverride("rich")}
              >
                <Icon name="letter-text" size="small" />
                <span>Rich</span>
              </button>
              <button
                type="button"
                class={`flex h-7 items-center gap-1 px-2 text-12-regular transition-colors ${effectiveMode() === "raw" ? "bg-surface-raised-base text-text-strong" : "text-text-weak hover:text-text-base"}`}
                onClick={() => setModeOverride("raw")}
              >
                <Icon name="code" size="small" />
                <span>Source</span>
              </button>
            </div>
          </Show>
          <Show when={fileData() && !fileData()!.readonly && fileData()!.kind !== "directory"}>
            <button
              type="button"
              class="flex h-7 items-center gap-1 rounded-md border border-border-weaker-base px-2.5 text-12-regular text-text-base hover:bg-surface-raised-base-hover transition-colors"
              onClick={() => void openInEditor()}
            >
              Open in Editor
            </button>
          </Show>
          <IconButton icon="refresh" variant="ghost" size="small" aria-label="Refresh" onClick={() => void refetch()} />
        </div>
      </header>

      <main class="relative min-h-0 flex-1 overflow-hidden">
        <Show when={!currentTarget()}>
          <div class="flex h-full items-center justify-center text-13-regular text-text-weak">
            Click a file link from your terminal to view it here.
          </div>
        </Show>

        <Show when={fileData.error}>
          {(err) => (
            <div class="flex h-full items-center justify-center p-6 text-13-regular text-text-weak">
              {err() instanceof Error ? err().message : String(err())}
            </div>
          )}
        </Show>

        <Show when={!fileData.error && fileData()}>
          {(data) => (
            <Switch>
              <Match when={data().kind === "directory"}>
                <ScrollView class="h-full">
                  <div class="mx-auto flex max-w-3xl flex-col gap-1 p-6">
                    <For each={data().entries ?? []}>
                      {(entry) => (
                        <button
                          type="button"
                          class="flex items-center gap-2.5 rounded-md px-3 py-1.5 text-left text-13-regular hover:bg-surface-raised-base-hover"
                          onClick={() => navigateTo({ path: entry.path })}
                        >
                          <Icon name={entry.isDirectory ? "folder" : "code"} size="small" class="text-text-weak" />
                          <span class="truncate text-text-strong">{entry.name}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </ScrollView>
              </Match>

              <Match when={data().kind === "image"}>
                <div class="flex h-full items-center justify-center overflow-auto bg-background-stronger p-6">
                  <img
                    src={`${serverUrl()}/host-file/raw?path=${encodeURIComponent(data().path)}`}
                    alt={data().name}
                    class="max-h-full max-w-full object-contain"
                  />
                </div>
              </Match>

              <Match when={data().kind === "pdf"}>
                <iframe
                  src={`${serverUrl()}/host-file/raw?path=${encodeURIComponent(data().path)}`}
                  title={data().name}
                  class="h-full w-full border-0"
                />
              </Match>

              <Match when={data().kind === "binary"}>
                <div class="flex h-full items-center justify-center text-13-regular text-text-weak">
                  Binary file ({data().mimeType}, {data().size ?? 0} bytes)
                </div>
              </Match>

              <Match when={data().kind === "text" && effectiveMode() === "rich"}>
                <ScrollView class="h-full">
                  <div class="mx-auto max-w-4xl px-8 py-6">
                    <DataProvider
                      data={EMPTY_DATA}
                      directory={data().path}
                      mediaUrl={serverUrl()}
                      mediaFetch={(input, init) => fetch(input, init)}
                    >
                      <Markdown
                        text={renderedMarkdown()}
                        cacheKey={`${data().path}:${renderedMarkdown().length}`}
                        onLinkClick={(href) => void handleLinkClick(href)}
                      />
                    </DataProvider>
                  </div>
                </ScrollView>
              </Match>

              <Match when={data().kind === "text" && effectiveMode() === "raw"}>
                <ScrollView class="h-full">
                  <div ref={codeHost} class="min-h-full select-text">
                    <Dynamic
                      component={FileViewer}
                      mode="text"
                      file={{
                        name: data().path,
                        contents: data().content ?? "",
                      }}
                      selectedLines={selectedLines()}
                      onRendered={scrollSelectedLineIntoView}
                      class="select-text"
                    />
                  </div>
                </ScrollView>
              </Match>
            </Switch>
          )}
        </Show>
      </main>
    </div>
  )
}
