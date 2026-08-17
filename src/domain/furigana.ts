export interface TextToken {
  type: 'text'
  value: string
}

export interface RubyToken {
  type: 'ruby'
  base: string
  reading: string
}

export type FuriganaToken = TextToken | RubyToken

const FURIGANA = /([㐀-䶿一-鿿豈-﫿々〆ヵヶ]+)\[(.+?)\]/gu

export function parseFurigana(value: string): FuriganaToken[] {
  const tokens: FuriganaToken[] = []
  let cursor = 0
  for (const match of value.matchAll(FURIGANA)) {
    const index = match.index
    if (index > cursor) tokens.push({ type: 'text', value: value.slice(cursor, index) })
    tokens.push({ type: 'ruby', base: match[1] ?? '', reading: match[2] ?? '' })
    cursor = index + match[0].length
  }
  if (cursor < value.length) tokens.push({ type: 'text', value: value.slice(cursor) })
  return tokens
}
