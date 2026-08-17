export function firstKana(reading: string): string {
  const normalized = reading.normalize('NFKC')
  return (
    Array.from(normalized).find((character) =>
      /[\u3041-\u3096\u30A1-\u30FA]/u.test(character),
    ) ?? ''
  )
}
