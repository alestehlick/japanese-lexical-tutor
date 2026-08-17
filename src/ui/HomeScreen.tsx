import { useRef, useState } from 'react'
import { REQUESTED_RETENTION_DEFAULT } from '../config'
import { parseBackup } from '../persistence/backup'
import {
  exportLearnerBackup,
  importLearnerBackup,
  saveSettings,
} from '../persistence/db'
import type { AppSettings } from '../types'

interface HomeScreenProps {
  due: number
  settings: AppSettings
  onStudy: () => void
  onRestored: () => void
  onSettings: (settings: AppSettings) => void
}

function downloadJson(value: unknown, filename: string) {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], {
    type: 'application/json',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

function backupFilename(prefix = 'japanese-lexical-tutor') {
  return `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}.backup.json`
}

export function HomeScreen({
  due,
  settings,
  onStudy,
  onRestored,
  onSettings,
}: HomeScreenProps) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [status, setStatus] = useState('')
  const [retention, setRetention] = useState(settings.requestedRetention)

  async function exportBackup() {
    try {
      downloadJson(await exportLearnerBackup(), backupFilename())
      setStatus('Backup exported.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Backup export failed.')
    }
  }

  async function prepareImport() {
    try {
      downloadJson(
        await exportLearnerBackup(),
        backupFilename('japanese-lexical-tutor-safety'),
      )
      setStatus('Safety backup created. Choose the backup to import.')
      fileInput.current?.click()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Safety backup failed.')
    }
  }

  async function importFile(file: File | undefined) {
    if (!file) return
    try {
      const backup = parseBackup(await file.text())
      await importLearnerBackup(backup)
      setStatus('Backup restored exactly.')
      onRestored()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Backup import failed safely.')
    } finally {
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  async function updateSettings() {
    if (!Number.isFinite(retention) || retention < 0.7 || retention > 0.97) {
      setStatus('Requested retention must be between 0.70 and 0.97.')
      return
    }
    const next: AppSettings = {
      ...settings,
      requestedRetention: retention,
      updatedAt: new Date().toISOString(),
    }
    try {
      await saveSettings(next)
      onSettings(next)
      setStatus('Settings saved for future reviews.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Settings could not be saved.')
    }
  }

  return (
    <main className="home-shell">
      <div className="home-center">
        <div className="home-kicker">Japanese lexical tutor</div>
        <h1>Study</h1>
        <div className="due-count" aria-live="polite">
          <strong>{due}</strong>
          <span>currently due</span>
        </div>
        <button className="study-button" type="button" onClick={onStudy} disabled={due === 0}>
          {due === 0 ? 'Nothing due' : 'Begin'}
        </button>
        <p className="migration-state">Review history: unmigrated</p>
      </div>

      <details className="home-settings">
        <summary>Data &amp; settings</summary>
        <div className="settings-body">
          <div className="backup-actions">
            <button type="button" onClick={() => void exportBackup()}>Export backup</button>
            <button type="button" onClick={() => void prepareImport()}>Import backup</button>
            <input
              ref={fileInput}
              hidden
              type="file"
              accept="application/json,.json"
              onChange={(event) => void importFile(event.target.files?.[0])}
            />
          </div>
          <label className="retention-setting">
            <span>Requested retention</span>
            <input
              type="number"
              min="0.70"
              max="0.97"
              step="0.01"
              value={retention}
              onChange={(event) => setRetention(event.target.valueAsNumber)}
            />
          </label>
          <div className="settings-actions">
            <button type="button" onClick={() => void updateSettings()}>Save</button>
            <button
              type="button"
              onClick={() => setRetention(REQUESTED_RETENTION_DEFAULT)}
            >
              Reset 0.90
            </button>
          </div>
          {status && <p className="settings-status" role="status">{status}</p>}
        </div>
      </details>
    </main>
  )
}
