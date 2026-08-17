import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { SHIRAKAWA_BASE } from '../config'
import { parseFurigana } from '../domain/furigana'

const KANJI = /[㐀-䶿一-鿿豈-﫿々〆ヵヶ]/u
const DOUBLE_TAP_MS = 430

interface FuriganaTextProps {
  value: string
  revealOnSingleTap?: boolean
  className?: string
}

export function FuriganaText({
  value,
  revealOnSingleTap = true,
  className = '',
}: FuriganaTextProps) {
  const tokens = parseFurigana(value)
  const [visible, setVisible] = useState<Set<number>>(new Set())

  function renderCharacters(text: string, tokenIndex: number | null) {
    return Array.from(text).map((character, index) =>
      KANJI.test(character) ? (
        <InteractiveKanji
          character={character}
          key={`${character}-${index}`}
          onSingleTap={
            revealOnSingleTap && tokenIndex !== null
              ? () =>
                  setVisible((current) => {
                    const next = new Set(current)
                    if (next.has(tokenIndex)) next.delete(tokenIndex)
                    else next.add(tokenIndex)
                    return next
                  })
              : undefined
          }
        />
      ) : (
        character
      ),
    )
  }

  return (
    <span className={className} lang="ja">
      {tokens.map((token, tokenIndex) =>
        token.type === 'ruby' ? (
          <ruby className={visible.has(tokenIndex) ? 'show-furigana' : ''} key={tokenIndex}>
            {renderCharacters(token.base, tokenIndex)}
            <rt>{token.reading}</rt>
          </ruby>
        ) : (
          <span key={tokenIndex}>{renderCharacters(token.value, null)}</span>
        ),
      )}
    </span>
  )
}

function InteractiveKanji({
  character,
  onSingleTap,
}: {
  character: string
  onSingleTap?: () => void
}) {
  const lastTap = useRef(0)
  const timer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  function handleTap(event: PointerEvent<HTMLSpanElement>) {
    event.preventDefault()
    event.stopPropagation()
    const now = event.timeStamp
    if (now - lastTap.current <= DOUBLE_TAP_MS) {
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current = null
      lastTap.current = 0
      window.open(
        `${SHIRAKAWA_BASE}${encodeURIComponent(character)}.html`,
        '_blank',
        'noopener,noreferrer',
      )
      return
    }
    lastTap.current = now
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      onSingleTap?.()
      timer.current = null
      lastTap.current = 0
    }, DOUBLE_TAP_MS + 20)
  }

  return (
    <span
      className="shirakawa-kanji"
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={handleTap}
    >
      {character}
    </span>
  )
}
