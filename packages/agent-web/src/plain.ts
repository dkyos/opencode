/** Text of an agent for a card: without the marks and page ids that only tools need. */
export const plain = (text: string) =>
  text
    // Page ids of the wiki: twelve letters and digits, small and capital. A bare word needs a digit to be taken for one.
    .replace(/`(?=\w*[A-Z])(?=\w*[a-z])[A-Za-z0-9]{12}`/g, "")
    .replace(/\b(?=\w*\d)(?=\w*[A-Z])(?=\w*[a-z])[A-Za-z0-9]{12}\b/g, "")
    .replace(/[`*]/g, "")
    .replace(/\((?:\s|,|·|출처:?)*\)/g, "")
    .replace(/\(\s*[,·]\s*/g, "(")
    .replace(/ {2,}/g, " ")
    .replace(/ +([,.)?!])/g, "$1")
    .trim()

/** The first sentence, and the rest: for a question that came as one long text. */
export function headline(text: string) {
  const clean = plain(text)
  const end = clean.length > 60 ? /[?.!](?=\s)/.exec(clean)?.index : undefined
  return end === undefined ? { title: clean, rest: "" } : { title: clean.slice(0, end + 1), rest: clean.slice(end + 1).trim() }
}
