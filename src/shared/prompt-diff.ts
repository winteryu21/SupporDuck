export type PromptDiffPart = {
  text: string
  changed: boolean
}

export type PromptDiff = {
  sent: PromptDiffPart[]
  revised: PromptDiffPart[]
}

const TOKEN_PATTERN = /\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu
const MAX_DIFF_CELLS = 250_000

function tokenize(value: string): string[] {
  return value.match(TOKEN_PATTERN) ?? []
}

function append(parts: PromptDiffPart[], text: string, changed: boolean): void {
  const previous = parts.at(-1)
  if (previous?.changed === changed) previous.text += text
  else parts.push({ text, changed })
}

function coarseDiff(sent: string[], revised: string[]): PromptDiff {
  let prefix = 0
  while (prefix < sent.length && prefix < revised.length && sent[prefix] === revised[prefix]) prefix++
  let suffix = 0
  while (
    suffix < sent.length - prefix &&
    suffix < revised.length - prefix &&
    sent[sent.length - 1 - suffix] === revised[revised.length - 1 - suffix]
  ) suffix++

  const sentParts: PromptDiffPart[] = []
  const revisedParts: PromptDiffPart[] = []
  append(sentParts, sent.slice(0, prefix).join(''), false)
  append(revisedParts, revised.slice(0, prefix).join(''), false)
  append(sentParts, sent.slice(prefix, sent.length - suffix).join(''), true)
  append(revisedParts, revised.slice(prefix, revised.length - suffix).join(''), true)
  if (suffix > 0) {
    append(sentParts, sent.slice(sent.length - suffix).join(''), false)
    append(revisedParts, revised.slice(revised.length - suffix).join(''), false)
  }
  return { sent: sentParts, revised: revisedParts }
}

/** Deterministic token diff with a bounded fallback for unusually large prompts. */
export function diffPrompts(sentValue: string, revisedValue: string): PromptDiff {
  const sent = tokenize(sentValue)
  const revised = tokenize(revisedValue)
  if (sent.length * revised.length > MAX_DIFF_CELLS) return coarseDiff(sent, revised)

  const table = Array.from(
    { length: sent.length + 1 },
    () => new Uint16Array(revised.length + 1),
  )
  for (let left = sent.length - 1; left >= 0; left--) {
    for (let right = revised.length - 1; right >= 0; right--) {
      table[left][right] = sent[left] === revised[right]
        ? table[left + 1][right + 1] + 1
        : Math.max(table[left + 1][right], table[left][right + 1])
    }
  }

  const sentParts: PromptDiffPart[] = []
  const revisedParts: PromptDiffPart[] = []
  let left = 0
  let right = 0
  while (left < sent.length && right < revised.length) {
    if (sent[left] === revised[right]) {
      append(sentParts, sent[left], false)
      append(revisedParts, revised[right], false)
      left++
      right++
    } else if (table[left + 1][right] >= table[left][right + 1]) {
      append(sentParts, sent[left], true)
      left++
    } else {
      append(revisedParts, revised[right], true)
      right++
    }
  }
  while (left < sent.length) append(sentParts, sent[left++], true)
  while (right < revised.length) append(revisedParts, revised[right++], true)
  return { sent: sentParts, revised: revisedParts }
}

