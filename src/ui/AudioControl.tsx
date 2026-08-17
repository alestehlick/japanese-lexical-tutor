import { useEffect, useRef, useState } from 'react'
import { mediaUrl } from '../domain/media'

interface AudioControlProps {
  filename: string
  available: boolean
  autoplay?: boolean
  label?: string
  compact?: boolean
}

export function AudioControl({
  filename,
  available,
  autoplay = false,
  label = 'Replay',
  compact = false,
}: AudioControlProps) {
  const audio = useRef<HTMLAudioElement>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!available || !autoplay || !audio.current) return
    const timer = window.setTimeout(() => {
      void audio.current?.play().catch(() => undefined)
    }, 140)
    return () => window.clearTimeout(timer)
  }, [autoplay, available, filename])

  if (!available || failed) {
    return (
      <div className="audio-missing" role="status">
        Audio unavailable · {filename || 'no filename'}
      </div>
    )
  }

  return (
    <div className={compact ? 'audio-unit compact' : 'audio-unit'}>
      <audio
        ref={audio}
        src={mediaUrl(filename)}
        preload="auto"
        playsInline
        onError={() => setFailed(true)}
      />
      <button
        className="audio-button"
        type="button"
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation()
          if (!audio.current) return
          audio.current.currentTime = 0
          void audio.current.play().catch(() => setFailed(true))
        }}
      >
        <span aria-hidden="true">▶</span>
        <span className="audio-label">{label}</span>
      </button>
    </div>
  )
}
