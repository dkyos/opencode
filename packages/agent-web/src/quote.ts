const MAX = 2000

/** The marked part of a reply goes ahead of the question as a Markdown quote, which models and people both read. */
export const withQuote = (quote: string, text: string) =>
  `${quote
    .slice(0, MAX)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}\n\n${text}`

export function splitQuote(message: string) {
  const lines = message.split("\n")
  const end = lines.findIndex((line) => !line.startsWith(">"))
  if (end < 1 || lines[end] !== "") return { text: message }
  return {
    quote: lines
      .slice(0, end)
      .map((line) => line.replace(/^> ?/, ""))
      .join("\n"),
    text: lines.slice(end + 1).join("\n"),
  }
}
