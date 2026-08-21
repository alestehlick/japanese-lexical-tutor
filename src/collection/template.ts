import type { CardRecord, CardTemplate, DeckRecord, NoteRecord, NoteTypeRecord } from './types'

export interface TemplateContext {
  note: NoteRecord
  noteType: NoteTypeRecord
  template: CardTemplate
  card?: CardRecord
  deck?: DeckRecord
  side: 'front' | 'back'
  frontHtml?: string
  clozeOrdinal?: number
}

export interface RenderedTemplate {
  html: string
  unsupported: string[]
  typedAnswerField?: string
}

function stripHtml(value: string): string {
  return value
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .trim()
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function isPresent(value: string | undefined): boolean {
  return Boolean(value && stripHtml(value).replace(/\[sound:[^\]]+]/g, 'x').trim())
}

function cloze(value: string, ordinal: number, answer: boolean): string {
  const expression = /\{\{c(\d+)::([\s\S]*?)(?:::(.*?))?}}/g
  return value.replace(expression, (_match, rawOrdinal: string, text: string, hint: string) => {
    if (Number(rawOrdinal) !== ordinal) return text
    if (answer) return `<span class="cloze">${text}</span>`
    return `<span class="cloze">[${hint || '…'}]</span>`
  })
}

function valuesFor(context: TemplateContext): Map<string, string> {
  const values = new Map<string, string>()
  context.noteType.fields.forEach((field) => values.set(field.name, context.note.fields[field.ordinal] ?? ''))
  if (context.card?.learningRole === 'listening_to_lexeme' && context.card.activationRequestedAt) {
    values.set('MakeListening', '1')
  }
  values.set('Tags', context.note.tags.join(' '))
  values.set('Type', context.noteType.name)
  values.set('Deck', context.deck?.name ?? '')
  values.set('Subdeck', context.deck?.name.split('::').pop() ?? '')
  values.set('Card', context.template.name)
  values.set('CardFlag', String(context.card?.flags ?? 0))
  values.set('FrontSide', context.frontHtml ?? '')
  return values
}

function renderConditionals(source: string, values: Map<string, string>): string {
  let output = source
  const block = /\{\{([#^])([^{}]+)}}([\s\S]*?)\{\{\/\2}}/g
  let previous = ''
  while (previous !== output) {
    previous = output
    output = output.replace(block, (_match, kind: string, name: string, body: string) => {
      const present = isPresent(values.get(name.trim()))
      return kind === '#' ? (present ? body : '') : present ? '' : body
    })
  }
  return output
}

export function renderAnkiTemplate(context: TemplateContext): RenderedTemplate {
  const values = valuesFor(context)
  const unsupported = new Set<string>()
  let typedAnswerField: string | undefined
  let html = renderConditionals(
    context.side === 'front' ? context.template.frontHtml : context.template.backHtml,
    values,
  )
  html = html.replace(/\{\{([^{}]+)}}/g, (_match, rawExpression: string) => {
    const parts = rawExpression.split(':')
    const fieldName = parts.at(-1)!.trim()
    const value = values.get(fieldName)
    if (parts[0] === 'type') {
      typedAnswerField = fieldName
      return context.side === 'front'
        ? `<input id="typeans" data-jlt-role="answer-input" autocomplete="off" spellcheck="false">`
        : '<code id="typeans" data-jlt-role="typed-answer-result"></code>'
    }
    if (parts[0] === 'text') return escapeHtml(stripHtml(value ?? ''))
    if (parts[0] === 'cloze') {
      return cloze(value ?? '', context.clozeOrdinal ?? context.card?.templateOrdinal ?? 1, context.side === 'back')
    }
    if (parts.length > 1) {
      unsupported.add(parts.slice(0, -1).join(':'))
      return `<span class="jlt-template-unsupported">Unsupported Anki filter: ${escapeHtml(parts.slice(0, -1).join(':'))}</span>`
    }
    if (value === undefined) {
      unsupported.add(`unknown-field:${fieldName}`)
      return `<span class="jlt-template-unsupported">Unknown field: ${escapeHtml(fieldName)}</span>`
    }
    return value
  })
  if (/\{\{[\s\S]*?}}/.test(html)) unsupported.add('unparsed-template-expression')
  return { html, unsupported: [...unsupported], typedAnswerField }
}

export function frontProducesCard(context: Omit<TemplateContext, 'side'>): boolean {
  const rendered = renderAnkiTemplate({ ...context, side: 'front' })
  const visible = rendered.html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .trim()
  return Boolean(visible) && rendered.unsupported.length === 0
}

export function templateHasFirstKanaHint(template: CardTemplate): boolean {
  return /reading-hint-button|data-jlt-event\s*=\s*["']hint:first_kana["']|data-jlt-hint\s*=\s*["']first_kana["']/i.test(template.frontHtml)
}

export const TEMPLATE_BRIDGE_CHANNEL = 'jlt-template-v1'

const SANDBOX_LAYOUT_GUARD = `
html {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
}
body.card {
  position: relative !important;
  inset: auto !important;
  top: auto !important;
  right: auto !important;
  bottom: auto !important;
  left: auto !important;
  box-sizing: border-box !important;
  width: 100% !important;
  min-width: 0 !important;
  max-width: none !important;
  height: 100% !important;
  min-height: 100% !important;
  margin: 0 !important;
  overflow: auto !important;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}
body.card > #jfreq-card {
  box-sizing: border-box;
  min-width: 100%;
  min-height: 100%;
}
`

export function buildSandboxDocument(options: {
  html: string
  css: string
  bridgeToken: string
  mediaPayloads: Map<string, { mimeType: string; base64: string }>
  suppressProgrammaticAudio?: boolean
}): string {
  let html = options.html
  let css = options.css
  const mediaEntries = [...options.mediaPayloads.entries()].map(([filename, payload], index) => ({
    filename,
    marker: `jlt-media://${index}`,
    ...payload,
  }))
  for (const entry of mediaEntries) {
    html = html.replaceAll(`[sound:${entry.filename}]`, `<audio controls src="${entry.marker}"></audio>`)
    html = html.replaceAll(entry.filename, entry.marker)
    css = css.replaceAll(entry.filename, entry.marker)
  }
  // Relative and network CSS URLs cannot resolve safely in an opaque-origin
  // card. Bound media markers are resolved below; all other URLs are muted.
  css = css.replace(/url\(\s*(?:(['"])(.*?)\1|([^)]*?))\s*\)/gi, (match, _quote: string | undefined, quoted: string | undefined, unquoted: string | undefined) => {
    const value = (quoted ?? unquoted ?? '').trim()
    return /^(?:data:|blob:|jlt-media:)/i.test(value) ? match : 'none'
  })
  const mediaBootstrap = `<script>
(() => {
  'use strict';
  const encoded = ${JSON.stringify(mediaEntries.map(({ marker, mimeType, base64 }) => ({ marker, mimeType, base64 })))};
  const urls = new Map(encoded.map(item => {
    const binary = atob(item.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return [item.marker, URL.createObjectURL(new Blob([bytes], { type: item.mimeType }))];
  }));
  const resolve = value => urls.get(String(value || '')) || value;
  const nativeSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, value) {
    return nativeSetAttribute.call(this, name, /^(?:src|href|poster)$/i.test(name) ? resolve(value) : value);
  };
  window.__jltResolveMedia = root => {
    const walker = document.createTreeWalker(root || document, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      for (const [marker, url] of urls) if (node.nodeValue && node.nodeValue.includes(marker)) node.nodeValue = node.nodeValue.replaceAll(marker, url);
    }
    for (const element of (root || document).querySelectorAll('[src],[href],[poster]')) {
      for (const name of ['src', 'href', 'poster']) {
        const value = element.getAttribute(name);
        if (value && urls.has(value)) nativeSetAttribute.call(element, name, urls.get(value));
      }
    }
  };
  addEventListener('pagehide', () => { for (const url of urls.values()) URL.revokeObjectURL(url); }, { once: true });
})();
</script>`
  html = html.replace(/<script\b/gi, '<script>window.__jltResolveMedia(document);</script><script')
  html += '<script>window.__jltResolveMedia(document);</script>'
  const bridge = `
<script>
(() => {
  'use strict';
  const channel = ${JSON.stringify(TEMPLATE_BRIDGE_CHANNEL)};
  const token = ${JSON.stringify(options.bridgeToken)};
  const send = (type, detail = {}) => parent.postMessage({ channel, token, type, detail }, '*');
  const suppressProgrammaticAudio = ${JSON.stringify(Boolean(options.suppressProgrammaticAudio))};
  let mediaGestureUntil = 0;
  let replayRequested = false;
  const markMediaGesture = () => { mediaGestureUntil = Date.now() + 1500; };
  addEventListener('pointerdown', markMediaGesture, true);
  addEventListener('touchstart', markMediaGesture, { capture: true, passive: true });
  addEventListener('click', markMediaGesture, true);
  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function() {
    const userRequested = replayRequested || Date.now() <= mediaGestureUntil;
    replayRequested = false;
    // The parent reviewer owns answer-side autoplay. Suppress delayed template
    // autoplay there, while preserving explicit replay clicks inside templates.
    if (suppressProgrammaticAudio && !userRequested) return Promise.resolve();
    const result = nativePlay.call(this);
    if (result && typeof result.catch === 'function') {
      result.catch(error => send('audio-error', { src: this.currentSrc || this.src || '', message: String(error?.message || error) }));
    }
    return result;
  };
  addEventListener('message', event => {
    const data = event.data || {};
    if (data.channel !== channel || data.token !== token || data.type !== 'replay-audio') return;
    const audio = document.querySelector('audio');
    if (audio) { replayRequested = true; audio.currentTime = 0; audio.play(); }
  });
  addEventListener('error', event => send('template-error', { message: event.message || 'Template error' }));
  addEventListener('unhandledrejection', event => send('template-error', { message: String(event.reason || 'Template rejection') }));
  addEventListener('input', event => {
    const target = event.target;
    if (target && (target.id === 'answer-input' || target.dataset?.jltRole === 'answer-input')) {
      send('typed-answer-changed', { value: target.value || '' });
    }
  }, true);
  addEventListener('click', event => {
    const target = event.target?.closest?.('#reading-hint-button,[data-jlt-event="hint:first_kana"]');
    if (target) send('hint-used', { hint: 'first_kana' });
    const link = event.target?.closest?.('a[href]');
    if (link) {
      const href = link.getAttribute('href') || '';
      if (href.toLowerCase().startsWith('https://')) {
        event.preventDefault();
        event.stopPropagation();
        send('external-link', { url: href });
      }
    }
  }, true);
  addEventListener('play', event => send('audio-played', { src: event.target?.currentSrc || '' }), true);
  addEventListener('error', event => {
    if (event.target instanceof HTMLMediaElement) send('audio-error', { src: event.target.currentSrc || '' });
  }, true);
  send('template-ready');
})();
</script>`
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob: data:; media-src blob: data:; style-src 'unsafe-inline'; script-src data:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"><style>${css}</style><style data-jlt-layout-guard>${SANDBOX_LAYOUT_GUARD}</style></head><body class="card">${mediaBootstrap}${html}${bridge}</body></html>`
}
