import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { buildSandboxDocument, renderAnkiTemplate, TEMPLATE_BRIDGE_CHANNEL } from '../collection/template'
import { bytesToBase64 } from '../collection/ids'
import type { CardRecord, DeckRecord, MediaAssetRecord, NoteRecord, NoteTypeRecord } from '../collection/types'

export interface TemplateEvent {
  type: 'typed-answer-changed' | 'hint-used' | 'audio-played' | 'audio-error' | 'template-error' | 'template-ready' | 'external-link'
  detail: Record<string, unknown>
}

export function TemplateFrame(props: {
  card: CardRecord
  note: NoteRecord
  noteType: NoteTypeRecord
  deck?: DeckRecord
  media: MediaAssetRecord[]
  side: 'front' | 'back'
  frontHtml?: string
  onEvent?: (event: TemplateEvent) => void
  replaySignal?: number
}) {
  const iframe = useRef<HTMLIFrameElement>(null)
  const [srcDoc, setSrcDoc] = useState('')
  const onEvent = props.onEvent
  const template = props.noteType.templates.find((candidate) => candidate.id === props.card.templateId)
  const bridgeToken = useId()
  const rendered = useMemo(() => template ? renderAnkiTemplate({
    note: props.note,
    noteType: props.noteType,
    template,
    card: props.card,
    deck: props.deck,
    side: props.side,
    frontHtml: props.frontHtml,
  }) : null, [props.card, props.deck, props.frontHtml, props.note, props.noteType, props.side, template])

  useEffect(() => {
    if (!rendered || !template) return
    let cancelled = false
    const update = window.setTimeout(() => void (async () => {
      const payloads = new Map<string, { mimeType: string; base64: string }>()
      for (const asset of props.media) {
        const declared = [...props.card.promptRequiredMedia, ...props.card.supplementaryMedia]
        if (rendered.html.includes(asset.filename) || declared.some((name) => name.toLowerCase() === asset.filename.toLowerCase())) {
          payloads.set(asset.filename, { mimeType: asset.mimeType, base64: bytesToBase64(new Uint8Array(await asset.blob.arrayBuffer())) })
        }
      }
      if (!cancelled) setSrcDoc(buildSandboxDocument({ html: rendered.html, css: props.noteType.css, bridgeToken, mediaPayloads: payloads }))
    })(), 0)
    return () => {
      cancelled = true
      window.clearTimeout(update)
    }
  }, [bridgeToken, props.card.promptRequiredMedia, props.card.supplementaryMedia, props.media, props.noteType.css, rendered, template])

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.source !== iframe.current?.contentWindow) return
      const data = event.data as { channel?: string; token?: string; type?: TemplateEvent['type']; detail?: Record<string, unknown> }
      if (data.channel !== TEMPLATE_BRIDGE_CHANNEL || data.token !== bridgeToken || !data.type) return
      if (data.type === 'external-link') {
        try {
          const url = new URL(String(data.detail?.url ?? ''))
          if (url.protocol === 'https:') window.open(url.href, '_blank', 'noopener,noreferrer')
        } catch {
          // Invalid or disallowed URLs are ignored by the parent boundary.
        }
      }
      onEvent?.({ type: data.type, detail: data.detail ?? {} })
    }
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [bridgeToken, onEvent])

  useEffect(() => {
    if (!props.replaySignal) return
    iframe.current?.contentWindow?.postMessage({ channel: TEMPLATE_BRIDGE_CHANNEL, token: bridgeToken, type: 'replay-audio' }, '*')
  }, [bridgeToken, props.replaySignal])

  if (!template) return <div className="template-failure">Card template is missing.</div>
  if (!rendered) return null
  return (
    <div className="template-frame-wrap">
      {rendered.unsupported.length > 0 && (
        <div className="template-warning" role="alert">
          Unsupported template feature: {rendered.unsupported.join(', ')}
        </div>
      )}
      <iframe
        ref={iframe}
        className="template-frame"
        title={`${template.name} ${props.side}`}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
      />
    </div>
  )
}
