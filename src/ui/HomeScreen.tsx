import type { CollectionSettings, InstallationMode } from '../collection/types'

export type AppScreen = 'home' | 'review' | 'browse' | 'add-note' | 'import' | 'note-types' | 'media' | 'settings'

export function HomeScreen(props: {
  due: number
  counts: { notes: number; cards: number }
  settings: CollectionSettings
  onNavigate: (screen: AppScreen) => void
  onTestMode: () => Promise<void>
  onLeaveTest: () => Promise<void>
}) {
  const canStudy = props.settings.installationMode === 'live' || props.settings.installationMode === 'test'
  const modeLabel: Record<InstallationMode, string> = {
    unmigrated: 'Unmigrated — permanent Study is locked',
    test: 'Test mode — reviews are disposable',
    live: 'Live — validated scheduling history',
  }
  return (
    <main className="home-shell">
      <div className="home-center">
        <div className="home-kicker">Japanese lexical tutor</div>
        <h1>Study</h1>
        <div className="due-count" aria-live="polite"><strong>{props.due}</strong><span>actionable due</span></div>
        <button className="study-button" type="button" disabled={!canStudy || props.due === 0} onClick={() => props.onNavigate('review')}>
          {!canStudy ? 'Migration required' : props.due === 0 ? 'Nothing due' : 'Begin'}
        </button>
        <p className={`migration-state mode-${props.settings.installationMode}`}>{modeLabel[props.settings.installationMode]}</p>
        {props.settings.installationMode === 'unmigrated' && (
          <button className="test-mode-action" type="button" onClick={() => void props.onTestMode()}>Try reviewer in test mode</button>
        )}
        {props.settings.installationMode === 'test' && (
          <button className="test-mode-action" type="button" onClick={() => void props.onLeaveTest()}>Discard test history</button>
        )}
      </div>
      <nav className="home-management" aria-label="Collection management">
        {([
          ['browse', 'Browse'],
          ['add-note', 'Add Note'],
          ['import', 'Import Anki package'],
          ['note-types', 'Note Types'],
          ['media', 'Media'],
          ['settings', 'Backup / Settings'],
        ] as const).map(([screen, label]) => <button key={screen} type="button" onClick={() => props.onNavigate(screen)}>{label}</button>)}
      </nav>
      <div className="collection-summary">{props.counts.notes} notes · {props.counts.cards} cards</div>
    </main>
  )
}
