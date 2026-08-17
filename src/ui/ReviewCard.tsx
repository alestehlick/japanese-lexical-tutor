import { useEffect, useMemo, useRef, useState } from 'react'
import { assessTypedAnswer } from '../domain/answer'
import { firstKana } from '../domain/hints'
import { buildFrontPrompt, isAudioAvailable } from '../domain/prompts'
import { createReviewEvent } from '../domain/review'
import {
  applyReview,
  formatInterval,
  previewReview,
  type ReviewPreview,
} from '../fsrs/adapter'
import {
  activateListening,
  commitReview,
  type ListeningActivationResult,
} from '../persistence/db'
import type {
  AppSettings,
  HintUse,
  ManualRating,
  ReviewContext,
} from '../types'
import { AudioControl } from './AudioControl'
import { FuriganaText } from './FuriganaText'

interface ReviewCardProps {
  context: ReviewContext
  settings: AppSettings
  availableMedia: ReadonlySet<string>
  onGraded: (stableId: string) => void
  onSkip: (abilityId: string) => void
  onExit: () => void
}

const ratings: ManualRating[] = ['Again', 'Hard', 'Good', 'Easy']

export function ReviewCard({
  context,
  settings,
  availableMedia,
  onGraded,
  onSkip,
  onExit,
}: ReviewCardProps) {
  const prompt = useMemo(
    () => buildFrontPrompt(context.lexeme, context.ability),
    [context],
  )
  const presentedAt = useRef(new Date())
  const grading = useRef(false)
  const [typedResponse, setTypedResponse] = useState('')
  const [hints, setHints] = useState<HintUse[]>([])
  const [revealedAt, setRevealedAt] = useState<Date | null>(null)
  const [schedulerReviewedAt, setSchedulerReviewedAt] = useState<Date | null>(null)
  const [preview, setPreview] = useState<ReviewPreview | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [activation, setActivation] = useState<ListeningActivationResult | null>(null)
  const [activating, setActivating] = useState(false)

  const assessment = useMemo(
    () => assessTypedAnswer(typedResponse, context.lexeme, context.ability.type),
    [context, typedResponse],
  )
  const testedAudioAvailable = prompt.audioFilename
    ? isAudioAvailable(prompt.audioFilename, availableMedia)
    : true
  const listeningPromptBroken =
    context.ability.type === 'listening_to_lexeme' && !testedAudioAvailable

  function revealAnswer() {
    if (revealedAt) return
    const now = new Date()
    setRevealedAt(now)
    setSchedulerReviewedAt(now)
    setPreview(
      previewReview(context.scheduler, now, settings.requestedRetention),
    )
  }

  async function grade(rating: ManualRating) {
    if (
      grading.current ||
      !revealedAt ||
      !schedulerReviewedAt ||
      !preview
    ) {
      return
    }
    grading.current = true
    setSaving(true)
    setError('')
    try {
      const stateAfter = applyReview(
        context.scheduler,
        rating,
        schedulerReviewedAt,
        settings.requestedRetention,
      )
      if (JSON.stringify(stateAfter.card) !== JSON.stringify(preview[rating].card)) {
        throw new Error('FSRS preview and applied scheduler result diverged.')
      }
      const event = createReviewEvent({
        context,
        presentedAt: presentedAt.current,
        answerRevealedAt: revealedAt,
        schedulerReviewedAt,
        gradedAt: new Date(),
        rating,
        schedulerStateAfter: stateAfter.card,
        typedResponse,
        typedAssessment: assessment,
        hints,
      })
      await commitReview(event, stateAfter)
      onGraded(context.lexeme.StableID)
    } catch (caught) {
      grading.current = false
      setError(caught instanceof Error ? caught.message : 'The review could not be saved.')
      setSaving(false)
    }
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (target?.tagName === 'INPUT' || event.isComposing) return
      if (event.key === 'Escape') onExit()
      if (!revealedAt && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault()
        revealAnswer()
      }
      if (revealedAt && /^[1-4]$/.test(event.key)) {
        const rating = ratings[Number(event.key) - 1]
        if (rating) void grade(rating)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  async function handleActivation() {
    if (activating) return
    setActivating(true)
    setError('')
    try {
      setActivation(
        await activateListening(context.lexeme, availableMedia, new Date()),
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Listening could not be activated.')
    } finally {
      setActivating(false)
    }
  }

  return (
    <main className="review-shell">
      <header className="review-header">
        <button className="quiet-button" type="button" onClick={onExit}>
          Exit
        </button>
        <span>{prompt.modeLabel}</span>
        <span className="review-number">{context.lexeme.Number}</span>
      </header>

      <section className={revealedAt ? 'review-content answer-side' : 'review-content front-side'}>
        {revealedAt ? (
          <AnswerSide
            context={context}
            assessmentMessage={assessment.message}
            assessmentKind={assessment.kind}
            typedResponse={typedResponse}
            assisted={hints.length > 0}
            availableMedia={availableMedia}
            activation={activation}
            activating={activating}
            onActivate={() => void handleActivation()}
          />
        ) : (
          <FrontSide
            context={context}
            typedResponse={typedResponse}
            setTypedResponse={setTypedResponse}
            typingEnabled={settings.typingEnabled}
            availableMedia={availableMedia}
            hints={hints}
            requestHint={() => {
              if (hints.length) return
              setHints([{ type: 'first_kana', requestedAt: new Date().toISOString() }])
            }}
          />
        )}
      </section>

      <footer className="review-footer">
        {error && <div className="persistence-error" role="alert">{error}</div>}
        {revealedAt && preview ? (
          <div className="grade-grid" aria-label="Grade this review">
            {ratings.map((rating, index) => (
              <button
                className={`grade-button grade-${rating.toLowerCase()}`}
                key={rating}
                type="button"
                disabled={saving}
                onClick={() => void grade(rating)}
              >
                <span>{rating}</span>
                <small>{formatInterval(preview[rating].intervalMs)}</small>
                <kbd>{index + 1}</kbd>
              </button>
            ))}
          </div>
        ) : listeningPromptBroken ? (
          <button
            className="show-answer-button"
            type="button"
            onClick={() => onSkip(context.ability.id)}
          >
            Skip unavailable prompt
          </button>
        ) : (
          <button className="show-answer-button" type="button" onClick={revealAnswer}>
            Show answer
          </button>
        )}
      </footer>
    </main>
  )
}

interface FrontSideProps {
  context: ReviewContext
  typedResponse: string
  setTypedResponse: (value: string) => void
  typingEnabled: boolean
  availableMedia: ReadonlySet<string>
  hints: HintUse[]
  requestHint: () => void
}

function FrontSide({
  context,
  typedResponse,
  setTypedResponse,
  typingEnabled,
  availableMedia,
  hints,
  requestHint,
}: FrontSideProps) {
  const { ability, lexeme } = context
  if (ability.type === 'print_to_sound') {
    return (
      <>
        <FuriganaText
          className="target-prompt"
          value={lexeme.PrintPrompt}
          revealOnSingleTap={false}
        />
        {lexeme.ContextCue && <p className="context-cue">{lexeme.ContextCue}</p>}
        <div className="hint-area">
          {hints.length ? (
            <span className="first-kana" lang="ja" aria-label="First kana hint">
              {firstKana(lexeme.Reading)}
            </span>
          ) : (
            <button className="hint-button" type="button" onClick={requestHint}>
              Show hint
            </button>
          )}
        </div>
        {typingEnabled && (
          <AnswerInput
            value={typedResponse}
            onChange={setTypedResponse}
            placeholder="type the reading (optional)"
          />
        )}
      </>
    )
  }
  if (ability.type === 'listening_to_lexeme') {
    const filename =
      ability.listeningPromptMode === 'phrase'
        ? lexeme.ListeningAudioFilename
        : lexeme.WordAudioFilename
    return (
      <>
        {ability.listeningPromptMode === 'phrase' && (
          <FuriganaText
            className="listening-frame"
            value={lexeme.ListeningClozeFrame}
            revealOnSingleTap={false}
          />
        )}
        <AudioControl
          filename={filename}
          available={availableMedia.has(filename)}
          autoplay
          label="Replay"
        />
        {typingEnabled && (
          <AnswerInput
            value={typedResponse}
            onChange={setTypedResponse}
            placeholder="type the word (optional)"
          />
        )}
      </>
    )
  }
  return (
    <>
      <div className="english-prompt">{lexeme.English}</div>
      {lexeme.Cue && <p className="context-cue">{lexeme.Cue}</p>}
      {lexeme.JapanesePhraseFrame && (
        <FuriganaText className="production-frame" value={lexeme.JapanesePhraseFrame} />
      )}
      {lexeme.PhraseEnglish && <p className="phrase-english">{lexeme.PhraseEnglish}</p>}
      {typingEnabled && (
        <AnswerInput
          value={typedResponse}
          onChange={setTypedResponse}
          placeholder="type the Japanese word (optional)"
        />
      )}
    </>
  )
}

function AnswerInput({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  return (
    <div className="input-wrap">
      <input
        className="answer-input"
        lang="ja"
        value={value}
        inputMode="text"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

interface AnswerSideProps {
  context: ReviewContext
  assessmentMessage: string
  assessmentKind: string
  typedResponse: string
  assisted: boolean
  availableMedia: ReadonlySet<string>
  activation: ListeningActivationResult | null
  activating: boolean
  onActivate: () => void
}

function AnswerSide({
  context,
  assessmentMessage,
  assessmentKind,
  typedResponse,
  assisted,
  availableMedia,
  activation,
  activating,
  onActivate,
}: AnswerSideProps) {
  const { ability, lexeme } = context
  const wordAvailable = availableMedia.has(lexeme.WordAudioFilename)
  return (
    <div className="answer-stack">
      {assisted && <div className="assisted-mark">Assisted</div>}
      {ability.type === 'print_to_sound' && <div className="reading-answer">{lexeme.Reading}</div>}
      <FuriganaText className="target-answer" value={lexeme.TargetDisplay || lexeme.Target} />
      {ability.type !== 'print_to_sound' && <div className="reading-answer">{lexeme.Reading}</div>}
      {typedResponse.trim() && (
        <div className={`typed-result typed-${assessmentKind}`}>
          <span lang="ja">{typedResponse}</span>
          <small>{assessmentMessage}</small>
        </div>
      )}

      <div className="answer-audio-row">
        {ability.type === 'listening_to_lexeme' ? (
          <>
            <AudioControl
              filename={
                ability.listeningPromptMode === 'phrase'
                  ? lexeme.ListeningAudioFilename
                  : lexeme.WordAudioFilename
              }
              available={availableMedia.has(
                ability.listeningPromptMode === 'phrase'
                  ? lexeme.ListeningAudioFilename
                  : lexeme.WordAudioFilename,
              )}
              label={ability.listeningPromptMode === 'phrase' ? 'Phrase' : 'Replay'}
              compact
            />
            {ability.listeningPromptMode === 'phrase' && (
              <AudioControl
                filename={lexeme.WordAudioFilename}
                available={wordAvailable}
                label="Word"
                compact
              />
            )}
          </>
        ) : (
          <AudioControl
            filename={lexeme.WordAudioFilename}
            available={wordAvailable}
            label="Replay"
            compact
          />
        )}
      </div>

      {ability.type === 'listening_to_lexeme' &&
        ability.listeningPromptMode === 'phrase' &&
        lexeme.ListeningPromptText && (
          <div className="heard-phrase">
            <span>Heard phrase</span>
            <FuriganaText value={lexeme.ListeningPromptText} />
          </div>
        )}

      <div className="meaning-answer">{lexeme.English}</div>
      {lexeme.Cue && <div className="cue-answer">{lexeme.Cue}</div>}

      <div className="lexical-details">
        {lexeme.Segmentation && (
          <p><span>Form</span>{lexeme.Segmentation}</p>
        )}
        {lexeme.UsageNote && (
          <p><span>Use</span>{lexeme.UsageNote}</p>
        )}
        {lexeme.OrthographyVariants && (
          <p><span>Writing</span>{lexeme.OrthographyVariants}</p>
        )}
      </div>

      {ability.type === 'print_to_sound' && (
        <div className="listening-activation">
          {!activation ? (
            <button className="text-control" type="button" disabled={activating} onClick={onActivate}>
              {activating ? 'Checking…' : 'Activate listening'}
            </button>
          ) : (
            <span role="status">
              {activation.status === 'activated'
                ? 'Listening will enter this session in about 15 minutes.'
                : activation.status === 'already_active'
                  ? 'Listening is already active.'
                  : activation.reason}
            </span>
          )}
        </div>
      )}

      {lexeme.UsageContrastNote && (
        <aside className="usage-contrast">
          <span>Usage &amp; contrast</span>
          <p>{lexeme.UsageContrastNote}</p>
        </aside>
      )}
    </div>
  )
}
