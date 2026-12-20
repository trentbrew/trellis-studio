import { describe, expect, it } from "bun:test"
import { parseFileUriOrPath, parseLineHash, preprocessHostMarkdown } from "./host-view"

describe("host-view helpers", () => {
  it("parses file:// URIs and #L line ranges cleanly", () => {
    expect(parseLineHash("#L12")).toEqual({ line: 12 })
    expect(parseLineHash("#L104-L143")).toEqual({ line: 104, endLine: 143 })
    expect(parseLineHash("#L40-30")).toEqual({ line: 40 })

    expect(parseFileUriOrPath("file:///home/trentbrew/repos/foo%20bar/doc.md#L10-L20")).toEqual({
      path: "/home/trentbrew/repos/foo bar/doc.md",
      line: 10,
      endLine: 20,
    })
  })

  it("rewrites wikilinks and relative .assets images outside fenced/inline code", () => {
    const input = [
      "# Title",
      "",
      "See [[ship-it|Ship It]] and `[[keep-literal]]` plus ![Diagram](./.assets/abc.png).",
      "",
      "```md",
      "[[inside-code-fence]]",
      "![Raw](./.assets/raw.png)",
      "```",
    ].join("\n")

    const output = preprocessHostMarkdown(input, {
      basePath: "/home/trentbrew/artifacts/arch.md",
      realBasePath: "/home/trentbrew/repos/trellis/docs/adr/0001.md",
    })

    expect(output).toContain("[Ship It](wikilink:ship-it)")
    expect(output).toContain("`[[keep-literal]]`")
    expect(output).toContain(
      "![Diagram](/host-file/raw?path=.%2F.assets%2Fabc.png&base=%2Fhome%2Ftrentbrew%2Fartifacts%2Farch.md&realBase=%2Fhome%2Ftrentbrew%2Frepos%2Ftrellis%2Fdocs%2Fadr%2F0001.md)",
    )
    expect(output).toContain("[[inside-code-fence]]")
    expect(output).toContain("![Raw](./.assets/raw.png)")
  })
})
