import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { mediaUrl } from './domain/media'
import { dueCardCount, selectNextCard } from './domain/cardQueue'
import type { CardRecord, CollectionSnapshot, NativeReviewRecord } from './collection/types'
import {
  activateListening,
  commitCardReview,
  enterTestMode,
  getCollectionSnapshot,
  initializeCollection,
  leaveTestMode,
  unburySessionCards,
  type DefaultCollectionSeed,
} from './persistence/collectionDb'
import { HomeScreen, type AppScreen } from './ui/HomeScreen'
import { CollectionReviewer } from './ui/CollectionReviewer'

const BrowseScreen = lazy(() => import('./ui/BrowseScreen'))
const ImportAnkiScreen = lazy(() => import('./ui/ImportAnkiScreen'))
const NoteTypesScreen = lazy(() => import('./ui/NoteTypesScreen'))
const MediaScreen = lazy(() => import('./ui/MediaScreen'))
const SettingsScreen = lazy(() => import('./ui/SettingsScreen'))
const NoteEditor = lazy(() => import('./ui/NoteEditor'))

async function loadDefaultSeed(): Promise<DefaultCollectionSeed> {
  const response = await fetch(`${import.meta.env.BASE_URL}data/default-collection.json`)
  if (!response.ok) throw new Error('The default collection asset could not be loaded.')
  return response.json() as Promise<DefaultCollectionSeed>
}

function primeAudio(): void {
  try {
    const AudioContextClass = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (AudioContextClass) {
      const context = new AudioContextClass()
      void context.resume().finally(() => void context.close())
    }
  } catch {
    // The reviewer reports actual media playback failures without grading the card.
  }
}

export default function App() {
  const [ready, setReady] = useState(false)
  const [fatalError, setFatalError] = useState('')
  const [status, setStatus] = useState('')
  const [screen, setScreen] = useState<AppScreen>('home')
  const [snapshot, setSnapshot] = useState<CollectionSnapshot | null>(null)
  const [reviewCardId, setReviewCardId] = useState<string | null>(null)
  const [pendingTargetCardId, setPendingTargetCardId] = useState<string | null>(null)
  const [reviewedCount, setReviewedCount] = useState(0)

  const artworkStyle = useMemo(() => ({ '--artwork-url': `url("${mediaUrl('_Jap background-dark.png')}")` }) as React.CSSProperties, [])

  const refresh = useCallback(async () => {
    const fresh = await getCollectionSnapshot({ includeMedia: true })
    setSnapshot(fresh)
    return fresh
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const seed = await loadDefaultSeed()
        await initializeCollection(seed)
        await unburySessionCards('all')
        await refresh()
        setReady(true)
      } catch (error) {
        setFatalError(error instanceof Error ? error.message : 'The tutor could not start.')
      }
    })()
  }, [refresh])

  useEffect(() => {
    if (!ready || screen !== 'home') return
    const timer = window.setInterval(() => void refresh(), 30_000)
    return () => window.clearInterval(timer)
  }, [ready, refresh, screen])

  const loadNext = useCallback((collection: CollectionSnapshot, previousNoteId: string | null, pending: string | null) => {
    const selection = selectNextCard({ cards: collection.cards, notes: collection.notes, now: new Date(), lastNoteId: previousNoteId, pendingTargetCardId: pending })
    setReviewCardId(selection.card?.id ?? null)
    setPendingTargetCardId(selection.pendingTargetCardId)
  }, [])

  async function navigate(next: AppScreen) {
    setStatus('')
    if (next === 'home' && screen === 'review') {
      await unburySessionCards(snapshot?.settings.installationMode === 'test' ? 'test' : 'persistent')
      await refresh()
    }
    if (next === 'review') {
      if (!snapshot || (snapshot.settings.installationMode !== 'test' && snapshot.settings.installationMode !== 'live')) return
      primeAudio()
      setReviewedCount(0)
      setPendingTargetCardId(null)
      loadNext(snapshot, null, null)
    }
    setScreen(next)
  }

  async function beginTest() {
    await enterTestMode()
    const fresh = await refresh()
    await navigateWithSnapshot('review', fresh)
  }

  async function navigateWithSnapshot(next: AppScreen, collection: CollectionSnapshot) {
    if (next === 'review') {
      primeAudio()
      setReviewedCount(0)
      setPendingTargetCardId(null)
      loadNext(collection, null, null)
    }
    setScreen(next)
  }

  async function discardTest() {
    await leaveTestMode()
    await refresh()
  }

  async function graded(before: CardRecord, after: CardRecord, event: NativeReviewRecord) {
    if (!before || !snapshot) return
    try {
      const mode = snapshot.settings.installationMode
      if (mode !== 'test' && mode !== 'live') throw new Error('Permanent Study is not available in unmigrated mode.')
      await commitCardReview(before, after, event, mode)
      const fresh = await refresh()
      setReviewedCount((value) => value + 1)
      loadNext(fresh, before.noteId, pendingTargetCardId)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'The review could not be saved.')
    }
  }

  if (!ready || !snapshot) {
    return <div className="app" style={artworkStyle}><main className="loading-shell"><p>{fatalError || 'Preparing the local collection…'}</p></main></div>
  }

  const due = dueCardCount(snapshot.cards, new Date())
  const reviewCard = snapshot.cards.find((card) => card.id === reviewCardId) ?? null
  const reviewNote = reviewCard ? snapshot.notes.find((note) => note.id === reviewCard.noteId) : undefined
  const reviewNoteType = reviewNote ? snapshot.noteTypes.find((noteType) => noteType.id === reviewNote.noteTypeId) : undefined
  const reviewDeck = reviewCard ? snapshot.decks.find((deck) => deck.id === reviewCard.deckId) : undefined
  const listeningTemplate = reviewNoteType?.templates.find((template) => !template.archivedAt && template.learningRole === 'listening_to_lexeme')
  const listeningSibling = reviewNote ? snapshot.cards.find((card) => !card.archivedAt && card.noteId === reviewNote.id && card.learningRole === 'listening_to_lexeme') : undefined
  const listeningControl = !listeningTemplate
    ? 'none' as const
    : listeningSibling?.userSuspended
      ? 'suspended' as const
      : !listeningSibling || listeningSibling.dormantByPedagogy
        ? 'activatable' as const
        : 'active' as const
  const managementProps = {
    snapshot,
    onBack: () => void navigate('home'),
    onChanged: async () => { await refresh() },
  }

  return (
    <div className="app" style={artworkStyle}>
      {screen === 'home' && <HomeScreen due={due} counts={{ notes: snapshot.notes.filter((note) => !note.archivedAt).length, cards: snapshot.cards.filter((card) => !card.archivedAt).length }} settings={snapshot.settings} onNavigate={(next) => void navigate(next)} onTestMode={beginTest} onLeaveTest={discardTest} />}
      {screen === 'review' && reviewCard && reviewNote && reviewNoteType && (
        <CollectionReviewer
          key={reviewCard.id}
          card={reviewCard}
          note={reviewNote}
          noteType={reviewNoteType}
          deck={reviewDeck}
          media={snapshot.media}
          settings={snapshot.settings}
          progress={`${reviewedCount + 1} · ${due} due`}
          listeningControl={listeningControl}
          onExit={() => void navigate('home')}
          onGrade={graded}
          onActivateListening={async () => {
            const mode = snapshot.settings.installationMode === 'test' ? 'test' : 'live'
            const result = await activateListening(reviewNote.id, new Date(), mode)
            await refresh()
            return result.status === 'already_active'
              ? 'Listening already active.'
              : result.status === 'manually_suspended'
                ? 'Listening card is manually suspended.'
                : result.status === 'waiting_for_audio'
                  ? 'Listening activation saved; waiting for audio.'
                  : 'Listening scheduled in ~15 min.'
          }}
        />
      )}
      {screen === 'review' && !reviewCard && <main className="empty-session"><p>No actionable cards are due.</p><small>Suspended, buried, and missing-media cards are excluded.</small><button type="button" onClick={() => void navigate('home')}>Return</button></main>}
      <Suspense fallback={<main className="loading-shell"><p>Opening collection tools…</p></main>}>
        {screen === 'browse' && <BrowseScreen {...managementProps} />}
        {screen === 'add-note' && <main className="management-shell"><header className="management-header"><button type="button" onClick={() => void navigate('home')}>Back</button><div><span>Authoring</span><h1>Add Note</h1></div></header><NoteEditor snapshot={snapshot} onSaved={async () => { await refresh() }} /></main>}
        {screen === 'import' && <ImportAnkiScreen {...managementProps} />}
        {screen === 'note-types' && <NoteTypesScreen {...managementProps} />}
        {screen === 'media' && <MediaScreen {...managementProps} />}
        {screen === 'settings' && <SettingsScreen {...managementProps} />}
      </Suspense>
      {status && <div className="global-status" role="alert">{status}</div>}
    </div>
  )
}
