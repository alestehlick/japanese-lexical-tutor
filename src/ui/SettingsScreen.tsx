import { useEffect, useRef, useState } from 'react'
import type { CollectionSnapshot } from '../collection/types'
import { getCollectionSnapshot, replaceCollection, saveSettings } from '../persistence/collectionDb'
import { backupFilename, createFullBackup, downloadBlob, parseFullBackup } from '../persistence/fullBackup'
import { listSyncConflicts } from '../persistence/syncDb'
import type { SyncConflictRecord } from '../cloud/types'

export default function SettingsScreen(props: { snapshot: CollectionSnapshot; onBack: () => void; onChanged: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null)
  const [settings, setLocalSettings] = useState(structuredClone(props.snapshot.settings))
  const [status, setStatus] = useState('')
  const [conflicts, setConflicts] = useState<SyncConflictRecord[]>([])

  useEffect(() => { void listSyncConflicts().then(setConflicts) }, [])

  async function exportBackup(prefix = 'japanese-lexical-tutor') {
    const snapshot = await getCollectionSnapshot({ includeMedia: true, testOverlay: false })
    const persistentSnapshot = snapshot.settings.installationMode === 'test'
      ? {
        ...snapshot,
        settings: {
          ...snapshot.settings,
          installationMode: snapshot.settings.preTestInstallationMode ?? 'unmigrated',
          installationReason: snapshot.settings.preTestInstallationReason ?? 'Permanent state preserved outside disposable Test mode.',
          preTestInstallationMode: undefined,
          preTestInstallationReason: undefined,
        },
      }
      : snapshot
    downloadBlob(await createFullBackup(persistentSnapshot), backupFilename(prefix))
  }

  async function restore(file: File | undefined) {
    if (!file) return
    try {
      const candidate = await parseFullBackup(file)
      if (!candidate.report.canCommit) throw new Error(candidate.report.errors.join(' '))
      await exportBackup('jlt-safety-before-restore')
      if (!window.confirm(`Restore ${candidate.report.notes} notes, ${candidate.report.cards} cards, and ${candidate.report.mediaFiles} media files? The current collection will be replaced.`)) return
      await replaceCollection(candidate)
      await props.onChanged()
      setStatus('Full collection restored after validation; a safety backup was downloaded first.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Restore failed safely.')
    } finally {
      if (input.current) input.current.value = ''
    }
  }

  async function persist() {
    if (!Number.isFinite(settings.requestedRetention) || settings.requestedRetention < 0.7 || settings.requestedRetention > 0.97) {
      setStatus('Requested retention must be between 0.70 and 0.97.')
      return
    }
    const next = { ...settings, productionFuzzEnabled: true, updatedAt: new Date().toISOString() }
    await saveSettings(next)
    await props.onChanged()
    setStatus('Settings saved. Production scheduling fuzz remains enabled; tests inject deterministic no-fuzz scheduling separately.')
  }

  return (
    <main className="management-shell">
      <header className="management-header"><button type="button" onClick={props.onBack}>Back</button><div><span>Collection</span><h1>Backup / Settings</h1></div></header>
      <section className="management-panel"><h2>Full collection backup</h2><p>The versioned ZIP includes note types, raw templates/CSS, notes, cards, scheduler state, review history, decks, settings, semantic roles, activations, migrations, and media bytes.</p><div className="form-actions"><button className="primary-action" type="button" onClick={() => void exportBackup()}>Export full backup</button><button type="button" onClick={() => input.current?.click()}>Restore backup</button><input ref={input} hidden type="file" accept=".zip,.jlt.zip,application/zip" onChange={(event) => void restore(event.target.files?.[0])} /></div></section>
      <section className="management-panel"><h2>Scheduler</h2><div className="form-grid"><label><span>Requested retention</span><input type="number" min="0.70" max="0.97" step="0.01" value={settings.requestedRetention} onChange={(event) => setLocalSettings({ ...settings, requestedRetention: event.target.valueAsNumber })} /></label><label><span>FSRS production fuzz</span><input value="Enabled" disabled /></label></div><p className="subtle">Imported per-card desired retention is used when present. Imported due state is preserved before the first web review.</p></section>
      <section className="management-panel"><h2>Media naming rules</h2><p>One rule per line. Supported tokens: <code>{'{stableId}'}</code>, <code>{'{cardId}'}</code>, and <code>{'{ext}'}</code>.</p><textarea className="source-editor" value={settings.mediaNamingRules.join('\n')} onChange={(event) => setLocalSettings({ ...settings, mediaNamingRules: event.target.value.split('\n').map((value) => value.trim()).filter(Boolean) })} /></section>
      <section className="management-panel"><h2>Installation state</h2><p><strong>{settings.installationMode}</strong> — {settings.installationReason}</p><p className="subtle">Live mode cannot be selected manually. It is granted only by the validation gate of an exact APKG migration or retained from a validated full backup.</p></section>
      {conflicts.length > 0 && <section className="management-panel"><h2>Preserved sync conflicts</h2><p>Study is locked while these records remain unresolved. Reconnect and return Home to retry automatic compare-and-swap reconciliation; export a backup before further collection editing.</p>{conflicts.map((conflict) => <p className="report-error" key={conflict.id}><strong>{conflict.entityKey ?? conflict.kind}</strong> — {conflict.message}</p>)}</section>}
      <div className="form-actions settings-save"><button className="primary-action" type="button" onClick={() => void persist()}>Save settings</button></div>
      {status && <p className="management-status" role="status">{status}</p>}
    </main>
  )
}
