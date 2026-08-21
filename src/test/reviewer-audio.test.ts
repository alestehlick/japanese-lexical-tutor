import { afterEach, describe, expect, it, vi } from 'vitest'

describe('persistent iPad reviewer audio session', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('does not let a delayed audio-unlock promise pause the real prompt', async () => {
    let releasePrime: (() => void) | undefined
    let plays = 0
    let pauses = 0

    class FakeAudio {
      paused = true
      muted = false
      src = ''
      currentTime = 0
      preload = ''
      get currentSrc() { return this.src }
      setAttribute() {}
      removeAttribute(name: string) { if (name === 'src') this.src = '' }
      load() {}
      pause() { pauses += 1; this.paused = true }
      play() {
        plays += 1
        this.paused = false
        if (plays === 1) return new Promise<void>((resolve) => { releasePrime = resolve })
        return Promise.resolve()
      }
    }

    vi.stubGlobal('Audio', FakeAudio)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:prompt')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const { reviewerAudio } = await import('../domain/reviewerAudio')

    reviewerAudio.prime()
    await reviewerAudio.play(new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }))
    expect(reviewerAudio.element.src).toBe('blob:prompt')
    expect(reviewerAudio.element.paused).toBe(false)
    expect(pauses).toBe(1)

    releasePrime?.()
    await Promise.resolve()
    expect(reviewerAudio.element.src).toBe('blob:prompt')
    expect(reviewerAudio.element.paused).toBe(false)
    expect(pauses).toBe(1)
  })
})
