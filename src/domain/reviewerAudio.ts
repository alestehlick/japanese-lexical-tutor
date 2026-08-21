const SILENT_WAV = 'data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAAABkYXRhAQAAAAA='

class ReviewerAudioSession {
  readonly element: HTMLAudioElement
  private objectUrl: string | null = null
  private operation = 0

  constructor() {
    this.element = new Audio()
    this.element.preload = 'auto'
    this.element.setAttribute('playsinline', '')
  }

  prime(): void {
    if (!this.element.paused || this.element.currentSrc) return
    const operation = ++this.operation
    this.element.muted = true
    this.element.src = SILENT_WAV
    void this.element.play().then(() => {
      if (operation !== this.operation) return
      this.element.pause()
      this.element.currentTime = 0
      this.element.muted = false
    }).catch(() => {
      if (operation !== this.operation) return
      this.element.muted = false
    })
  }

  async play(blob: Blob): Promise<void> {
    this.stop(false)
    ++this.operation
    this.objectUrl = URL.createObjectURL(blob)
    this.element.src = this.objectUrl
    this.element.muted = false
    this.element.currentTime = 0
    await this.element.play()
  }

  stop(clearSource = true): void {
    ++this.operation
    this.element.pause()
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl)
    this.objectUrl = null
    if (clearSource) {
      this.element.removeAttribute('src')
      this.element.load()
    }
  }
}

export const reviewerAudio = new ReviewerAudioSession()
