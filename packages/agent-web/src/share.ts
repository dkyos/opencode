import { parseChart, tableOf } from "./chart"

/** A reply as a messenger shows it: these print Markdown's marks instead of applying them. */
export const plainText = (markdown: string) =>
  markdown
    .split(/(```[\s\S]*?```)/)
    .map((part) =>
      part.startsWith("```chart")
        ? chartText(part.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, ""))
        : part.startsWith("```")
        ? part.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "")
        : part
            .replace(/^#{1,6}\s+/gm, "")
            .replace(/^([ \t]*)[-*+][ \t]+/gm, "$1• ")
            .replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-*:?[ \t]*$\n?/gm, "")
            .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_, row: string) => row.split("|").map((cell) => cell.trim()).join(" / "))
            .replace(/!?\[([^\]]*)\]\((\S+?)\)/g, (_, text: string, url: string) => (text && text !== url ? `${text} (${url})` : url))
            .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
            .replace(/`([^`\n]+)`/g, "$1"),
    )
    .join("")
    .trim()

/** A chart as its title and a line per row of numbers. */
function chartText(source: string) {
  const chart = parseChart(source)
  if (!chart) return source
  const [head, ...rows] = tableOf(chart)
  const single = chart.type !== "scatter" && chart.series.length === 1
  return [
    ...(chart.title ? [chart.title] : []),
    ...rows.map(([name, ...cells]) => `• ${name}: ${cells.map((cell, i) => (single ? cell : `${head![i + 1]} ${cell}`)).join(", ")}`),
  ].join("\n")
}

/** Opens the device's share sheet; without one the text is copied. */
export async function share(text: string): Promise<"shared" | "copied" | "cancelled"> {
  const data = { text: plainText(text) }
  if (navigator.share && navigator.canShare?.(data) !== false)
    try {
      await navigator.share(data)
      return "shared"
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return "cancelled"
    }
  await navigator.clipboard.writeText(data.text)
  return "copied"
}
