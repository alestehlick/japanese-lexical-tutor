import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { buildSandboxDocument, renderAnkiTemplate, TEMPLATE_BRIDGE_CHANNEL } from '../collection/template'
import { bytesToBase64 } from '../collection/ids'
import { templateMediaCandidates } from '../collection/media'
import type { CardRecord, DeckRecord, MediaAssetRecord, NoteRecord, NoteTypeRecord } from '../collection/types'


const TEMPLATE_LOADING_DOCUMENT = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>html,body{width:100%;height:100%;margin:0;background:#17121d}</style></head><body></body></html>'

function externalizeSandboxScripts(source: string): string {
  const parsed = new DOMParser().parseFromString(source, 'text/html')
  for (const script of parsed.querySelectorAll('script:not([src])')) {
    const encoded = bytesToBase64(new TextEncoder().encode(script.textContent ?? ''))
    script.textContent = ''
    script.setAttribute('src', `data:text/javascript;base64,${encoded}`)
  }
  return `<!doctype html>${parsed.documentElement.outerHTML}`
}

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
  const bridgeToken = useId()
  const [srcDoc, setSrcDoc] = useState(TEMPLATE_LOADING_DOCUMENT)
  const [documentVersion, setDocumentVersion] = useState(0)
  const onEvent = props.onEvent
  const template = props.noteType.templates.find((candidate) => candidate.id === props.card.templateId)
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
    // New card instances start on a dark loading document; while changing
    // front/back, keep the previous side visible until the next srcDoc is ready.
    void (async () => {
      const payloads = new Map<string, { mimeType: string; base64: string }>()
      const wanted = new Set(templateMediaCandidates(props.card, props.side, rendered.html).map((filename) => filename.toLowerCase()))
      for (const asset of props.media) {
        if (!wanted.has(asset.filename.toLowerCase())) continue
        try {
          payloads.set(asset.filename, { mimeType: asset.mimeType, base64: bytesToBase64(new Uint8Array(await asset.blob.arrayBuffer())) })
        } catch {
          // A broken optional media blob must not prevent the lexical prompt
          // itself from rendering. Prompt-required media remains guarded by
          // the queue and the reviewer replay path.
        }
      }
      if (!cancelled) {
        const externalized = externalizeSandboxScripts(buildSandboxDocument({
          html: rendered.html,
          css: props.noteType.css,
          bridgeToken,
          mediaPayloads: payloads,
          suppressProgrammaticAudio: true,
        }))
        setSrcDoc(externalized)
        // WebKit and Chromium can retain the first opaque srcdoc document when
        // a sandboxed iframe's attribute changes immediately after mounting.
        // A keyed remount makes the new document an explicit navigation.
        setDocumentVersion((version) => version + 1)
      }
    })()
    return () => { cancelled = true }
  }, [bridgeToken, props.card, props.media, props.noteType.css, props.side, rendered, template])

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
        key={documentVersion}
        ref={iframe}
        className="template-frame"
        title={`${template.name} ${props.side}`}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
      />
    </div>
  )
}
