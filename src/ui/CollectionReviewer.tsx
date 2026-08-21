import { useEffect, useMemo, useState } from 'react'
import { firstKana } from '../domain/hints'
import { normalizeJapaneseInput } from '../domain/answer'
import { cardSchedulerState, previewCardReview } from '../fsrs/cardScheduler'
import { formatInterval } from '../fsrs/adapter'
import { renderAnkiTemplate, templateHasFirstKanaHint } from '../collection/template'
import { isAudioFilename, replayMediaCandidates } from '../collection/media'
import type {
  CardRecord,
  CollectionSettings,
  DeckRecord,
  MediaAssetRecord,
  NativeReviewRecord,
  NoteRecord,
  NoteTypeRecord,
} from '../collection/types'
import type { ManualRating, TypedAssessment } from '../types'
import { TemplateFrame, type TemplateEvent } from './TemplateFrame'
import { reviewerAudio } from '../domain/reviewerAudio'

const ratings: ManualRating[] = ['Again', 'Hard', 'Good', 'Easy']

function fieldValue(note: NoteRecord, noteType: NoteTypeRecord, name: string): string {
  const field = noteType.fields.find((candidate) => candidate.name === name)
  return field ? note.fields[field.ordinal] ?? '' : ''
}

function assessTyped(response: string, note: NoteRecord, noteType: NoteTypeRecord, role: CardRecord['learningRole']): TypedAssessment {
  const normalizedResponse = normalizeJapaneseInput(response)
  if (!normalizedResponse) return { kind: 'not_used', normalizedResponse: '', message: '' }
  const reading = normalizeJapaneseInput(fieldValue(note, noteType, 'Reading'))
  const target = normalizeJapaneseInput(fieldValue(note, noteType, 'Target')).replace(/[〜～]/gu, '')
  const responseBare = normalizedResponse.replace(/[〜～]/gu, '')
  if (normalizedResponse === reading && role === 'print_to_sound') return { kind: 'correct_reading', normalizedResponse, message: 'Reading matches.' }
  if (responseBare && responseBare === target) return { kind: 'correct_target', normalizedResponse, message: 'Lexical form matches.' }
  if (normalizedResponse === reading) return { kind: 'phonological_only', normalizedResponse, message: 'Pronunciation retrieved; orthography not verified.' }
  return { kind: 'incorrect', normalizedResponse, message: 'Response does not match the note reading or target.' }
}

function stateFromFsrs(value: number): CardRecord['state'] {
  return value === 1 ? 'learning' : value === 2 ? 'review' : value === 3 ? 'relearning' : 'new'
}

export function CollectionReviewer(props: {
  card: CardRecord
  note: NoteRecord
  noteType: NoteTypeRecord
  deck?: DeckRecord
  media: MediaAssetRecord[]
  settings: CollectionSettings
  progress: string
  onExit: () => void
  onGrade: (before: CardRecord, after: CardRecord, event: NativeReviewRecord) => Promise<void>
  onActivateListening: () => Promise<string>
  listeningControl: 'activatable' | 'active' | 'suspended' | 'none'
}) {
  const [revealed, setRevealed] = useState(false)
  const [presentedAt] = useState(() => new Date())
  const [revealedAt, setRevealedAt] = useState<Date | null>(null)
  const [typed, setTyped] = useState('')
  const [hints, setHints] = useState<Array<{ type: string; at: string }>>([])
  const [kana, setKana] = useState('')
  const [audioFailure, setAudioFailure] = useState('')
  const [templateError, setTemplateError] = useState('')
  const [saving, setSaving] = useState(false)
  const [activationStatus, setActivationStatus] = useState('')
  const [promptAudioPlayed, setPromptAudioPlayed] = useState(props.card.learningRole !== 'listening_to_lexeme')
  const template = props.noteType.templates.find((candidate) => candidate.id === props.card.templateId)!
  const frontHtml = useMemo(() => renderAnkiTemplate({ note: props.note, noteType: props.noteType, template, card: props.card, deck: props.deck, side: 'front' }).html, [props.card, props.deck, props.note, props.noteType, template])
  const requestedRetention = props.card.importedScheduling?.desiredRetention
    ?? props.deck?.importedConfig?.desiredRetention
    ?? props.settings.requestedRetention
  const preview = useMemo(() => revealedAt ? previewCardReview(props.card, revealedAt, requestedRetention, { weights: props.deck?.importedConfig?.fsrsParameters }) : null, [props.card, props.deck?.importedConfig?.fsrsParameters, requestedRetention, revealedAt])

  useEffect(() => () => reviewerAudio.stop(), [])

  useEffect(() => {
    if (props.card.learningRole === 'listening_to_lexeme') void playAppAudio('front', true)
    // Each reviewer is keyed by card id, so this intentionally runs once for
    // the newly mounted prompt and never restarts audio during local UI state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const visibility = () => { if (document.visibilityState === 'hidden') reviewerAudio.stop(false) }
    document.addEventListener('visibilitychange', visibility)
    return () => document.removeEventListener('visibilitychange', visibility)
  }, [])

  function handleTemplateEvent(event: TemplateEvent) {
    if (event.type === 'typed-answer-changed') setTyped(String(event.detail.value ?? ''))
    if (event.type === 'hint-used') setHints((current) => [...current, { type: String(event.detail.hint ?? 'template_hint'), at: new Date().toISOString() }])
    if (event.type === 'audio-played') {
      setAudioFailure('')
      if (!revealed) setPromptAudioPlayed(true)
    }
    // Front-side audio is part of a Listening retrieval and must be surfaced if
    // blocked. Back-side playback is owned by the parent reviewer so delayed
    // template autoplay failures are intentionally ignored.
    if (event.type === 'audio-error' && !revealed) setAudioFailure(String(event.detail.message ?? 'Audio playback was blocked.'))
    if (event.type === 'template-error') setTemplateError(String(event.detail.message ?? 'Template error'))
  }

  function reveal() {
    const now = new Date()
    setAudioFailure('')
    // Start answer audio while the Show Answer click still owns transient user
    // activation. Waiting for the back iframe to mount would lose that gesture
    // and browsers would reject its delayed autoplay. Missing answer audio is
    // supplementary and therefore does not block revealing the answer.
    if (props.card.supplementaryMedia.length > 0) void playAppAudio('back', false)
    setRevealedAt(now)
    setRevealed(true)
  }

  function useFirstKana() {
    const value = firstKana(fieldValue(props.note, props.noteType, 'Reading'))
    setKana(value)
    setHints((current) => [...current, { type: 'first_kana', at: new Date().toISOString() }])
  }

  async function playAppAudio(side: 'front' | 'back', reportMissing = true) {
    const candidates = replayMediaCandidates(props.card, side)
    const required = new Set(candidates.map((filename) => filename.toLowerCase()))
    const asset = props.media.find((candidate) => required.has(candidate.filename.toLowerCase()) && (candidate.mimeType.startsWith('audio/') || isAudioFilename(candidate.filename)))
    if (!asset) {
      if (reportMissing) setAudioFailure(side === 'front'
        ? 'The prompt audio file is not available in the local media library.'
        : 'The answer audio file is not available in the local media library.')
      return false
    }
    const element = reviewerAudio.element
    element.addEventListener('playing', () => setAudioFailure(''), { once: true })
    if (side === 'front') element.addEventListener('playing', () => setPromptAudioPlayed(true), { once: true })
    try {
      await reviewerAudio.play(asset.blob)
      return true
    } catch {
      if (side === 'front') setAudioFailure('Tap Replay audio to hear the prompt.')
      else setAudioFailure('Tap Replay audio to hear the answer.')
      return false
    }
  }

  async function replayAudio() {
    await playAppAudio(revealed ? 'back' : 'front', true)
  }

  async function grade(rating: ManualRating) {
    if (!preview || !revealedAt || saving) return
    setSaving(true)
    const gradedAt = new Date()
    const selected = preview[rating].card
    const after: CardRecord = {
      ...props.card,
      state: stateFromFsrs(selected.state),
      dueAt: selected.due,
      dueSort: Date.parse(selected.due),
      fsrsState: selected,
      targetedInterventionDueAt: undefined,
    }
    const assessment = assessTyped(typed, props.note, props.noteType, props.card.learningRole)
    const event: NativeReviewRecord = {
      eventId: crypto.randomUUID(),
      cardId: props.card.id,
      noteId: props.note.id,
      noteTypeId: props.noteType.id,
      templateId: template.id,
      stableId: props.note.stableId,
      learningRole: props.card.learningRole,
      presentedAt: presentedAt.toISOString(),
      answerRevealedAt: revealedAt.toISOString(),
      gradedAt: gradedAt.toISOString(),
      responseLatencyMs: Math.max(0, revealedAt.getTime() - presentedAt.getTime()),
      rating,
      schedulerStateBefore: cardSchedulerState(props.card),
      schedulerStateAfter: selected,
      nextDueAt: selected.due,
      typedResponse: typed.trim() || null,
      typedAssessment: assessment,
      hintEvents: hints,
      assistedRetrieval: hints.length > 0,
      promptModality: props.card.learningRole === 'listening_to_lexeme' ? 'audio' : props.card.learningRole === 'anchored_production' ? 'english_anchor' : 'visual_print',
      source: props.settings.installationMode === 'test' ? 'web_test' : 'web_live',
    }
    try {
      await props.onGrade(props.card, after, event)
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="review-shell generic-reviewer">
      <header className="review-header">
        <button className="quiet-button" type="button" onClick={props.onExit}>Exit</button>
        <span>{template.name}</span>
        <span className="review-number">{props.progress}</span>
      </header>
      <section className="review-content template-review-content">
        <TemplateFrame
          card={props.card}
          note={props.note}
          noteType={props.noteType}
          deck={props.deck}
          media={props.media}
          side={revealed ? 'back' : 'front'}
          frontHtml={frontHtml}
          onEvent={handleTemplateEvent}
        />
        {!revealed && props.card.learningRole === 'print_to_sound' && !templateHasFirstKanaHint(template) && (
          <div className="review-interventions">
            {!kana ? <button className="text-control" type="button" onClick={useFirstKana}>First kana</button> : <span className="first-kana">{kana}</span>}
          </div>
        )}
        {revealed && props.card.learningRole === 'print_to_sound' && props.listeningControl !== 'none' && (
          <div className="review-interventions">
            {props.listeningControl === 'activatable' && <button className="text-control" type="button" onClick={() => void props.onActivateListening().then(setActivationStatus).catch((error) => setActivationStatus(error instanceof Error ? error.message : 'Activation failed.'))}>Activate listening</button>}
            {props.listeningControl === 'active' && <span>Listening active</span>}
            {props.listeningControl === 'suspended' && <span>Listening suspended</span>}
            {activationStatus && <span role="status">{activationStatus}</span>}
          </div>
        )}
        {audioFailure && (
          <div className="audio-playback-warning" role="alert">
            <span>{audioFailure}</span>
            <button type="button" onClick={() => void replayAudio()}>Replay audio</button>
          </div>
        )}
        {templateError && <div className="template-warning" role="alert">Template error: {templateError}</div>}
      </section>
      <footer className="review-footer">
        {!revealed ? (
          <button className="show-answer-button" type="button" disabled={Boolean(templateError) || !promptAudioPlayed} onClick={reveal}>{!promptAudioPlayed ? 'Play prompt audio first' : 'Show answer'}</button>
        ) : (
          <div className="grade-grid">
            {ratings.map((rating) => (
              <button key={rating} className={`grade-button grade-${rating.toLowerCase()}`} type="button" disabled={saving || Boolean(templateError)} onClick={() => void grade(rating)}>
                <span>{rating}</span>
                <small>{preview ? formatInterval(preview[rating].intervalMs) : ''}</small>
              </button>
            ))}
          </div>
        )}
      </footer>
    </main>
  )
}
