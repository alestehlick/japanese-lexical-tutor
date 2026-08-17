import { useCallback, useEffect, useMemo, useState } from 'react'
import lexemeData from './data/lexemes.json'
import mediaData from './data/available-media.json'
import { mediaUrl } from './domain/media'
import { dueCount, selectNextReview } from './domain/queue'
import {
  getSettings,
  getStudySnapshot,
  initializeDatabase,
} from './persistence/db'
import type {
  AppSettings,
  AbilityType,
  CanonicalLexeme,
  ReviewContext,
} from './types'
import { HomeScreen } from './ui/HomeScreen'
import { ReviewCard } from './ui/ReviewCard'

const canonicalLexemes = lexemeData as CanonicalLexeme[]
const availableMedia = new Set(mediaData.available)

export default function App() {
  const [ready, setReady] = useState(false)
  const [fatalError, setFatalError] = useState('')
  const [screen, setScreen] = useState<'home' | 'review'>('home')
  const [due, setDue] = useState(0)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [review, setReview] = useState<ReviewContext | null>(null)
  const [lastStableId, setLastStableId] = useState<string | null>(null)
  const [lastAbilityType, setLastAbilityType] = useState<AbilityType | null>(null)
  const [skipped, setSkipped] = useState<Set<string>>(new Set())

  const artworkStyle = useMemo(
    () =>
      ({
        '--artwork-url': `url("${mediaUrl('_Jap background-dark.png')}")`,
      }) as React.CSSProperties,
    [],
  )

  const refreshHome = useCallback(async () => {
    const snapshot = await getStudySnapshot()
    setDue(dueCount(snapshot.abilities, snapshot.states, new Date()))
    setSettings(await getSettings())
  }, [])

  const loadNext = useCallback(
    async (
      previousStableId: string | null,
      excluded = skipped,
      preferredType: AbilityType | null = null,
    ) => {
      const snapshot = await getStudySnapshot()
      const lexemeById = new Map(
        snapshot.lexemes.map((lexeme) => [lexeme.StableID, lexeme]),
      )
      const next = selectNextReview(
        snapshot.abilities,
        snapshot.states,
        lexemeById,
        new Date(),
        previousStableId,
        excluded,
        preferredType,
      )
      setReview(next)
      setDue(dueCount(snapshot.abilities, snapshot.states, new Date()))
    },
    [skipped],
  )

  useEffect(() => {
    void (async () => {
      try {
        await initializeDatabase(canonicalLexemes)
        await refreshHome()
        setReady(true)
      } catch (error) {
        setFatalError(
          error instanceof Error ? error.message : 'The tutor could not start.',
        )
      }
    })()
  }, [refreshHome])

  useEffect(() => {
    if (!ready || screen !== 'home') return
    const timer = window.setInterval(() => void refreshHome(), 30_000)
    return () => window.clearInterval(timer)
  }, [ready, refreshHome, screen])

  async function beginStudy() {
    setSkipped(new Set())
    setScreen('review')
    await loadNext(lastStableId, new Set(), nextAbilityType(lastAbilityType))
  }

  async function handleGraded(stableId: string) {
    setLastStableId(stableId)
    const completedType = review?.ability.type ?? null
    setLastAbilityType(completedType)
    await loadNext(stableId, skipped, nextAbilityType(completedType))
  }

  async function handleSkip(abilityId: string) {
    const nextSkipped = new Set(skipped)
    nextSkipped.add(abilityId)
    setSkipped(nextSkipped)
    const skippedType = review?.ability.type ?? lastAbilityType
    setLastAbilityType(skippedType)
    await loadNext(
      lastStableId,
      nextSkipped,
      nextAbilityType(skippedType),
    )
  }

  async function exitStudy() {
    setScreen('home')
    setReview(null)
    setSkipped(new Set())
    await refreshHome()
  }

  return (
    <div className="app" style={artworkStyle}>
      {!ready ? (
        <main className="loading-shell">
          <p>{fatalError || 'Preparing your lexical state…'}</p>
        </main>
      ) : screen === 'home' && settings ? (
        <HomeScreen
          due={due}
          settings={settings}
          onStudy={() => void beginStudy()}
          onRestored={() => void refreshHome()}
          onSettings={setSettings}
        />
      ) : review && settings ? (
        <ReviewCard
          key={review.ability.id}
          context={review}
          settings={settings}
          availableMedia={availableMedia}
          onGraded={(stableId) => void handleGraded(stableId)}
          onSkip={(abilityId) => void handleSkip(abilityId)}
          onExit={() => void exitStudy()}
        />
      ) : (
        <main className="empty-session">
          <p>No available abilities are due.</p>
          {skipped.size > 0 && <small>{skipped.size} unavailable listening prompt(s) skipped.</small>}
          <button type="button" onClick={() => void exitStudy()}>Return</button>
        </main>
      )}
    </div>
  )
}

function nextAbilityType(previous: AbilityType | null): AbilityType {
  if (previous === 'print_to_sound') return 'listening_to_lexeme'
  if (previous === 'listening_to_lexeme') return 'anchored_production'
  return 'print_to_sound'
}
