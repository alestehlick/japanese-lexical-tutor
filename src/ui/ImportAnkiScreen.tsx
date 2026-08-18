import { useRef, useState } from 'react'
import type { CollectionSnapshot, ValidatedCollectionImport } from '../collection/types'
import { decodeAnkiPackage } from '../import/ankiPackage'
import { createFullBackup, downloadBlob, backupFilename } from '../persistence/fullBackup'
import { replaceCollection } from '../persistence/collectionDb'

export default function ImportAnkiScreen(props: { snapshot: CollectionSnapshot; onBack: () => void; onChanged: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null)
  const [candidate, setCandidate] = useState<ValidatedCollectionImport | null>(null)
  const [status, setStatus] = useState('')
  const [working, setWorking] = useState(false)

  async function inspect(file: File | undefined) {
    if (!file) return
    setWorking(true)
    setStatus('Decoding and validating locally…')
    setCandidate(null)
    try {
      const decoded = await decodeAnkiPackage(file)
      setCandidate(decoded)
      setStatus(decoded.report.canCommit ? 'Package validated. Review the report before replacement.' : 'Validation failed; the current collection is untouched.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'The package could not be decoded.')
    } finally {
      setWorking(false)
      if (input.current) input.current.value = ''
    }
  }

  async function commit() {
    if (!candidate?.report.canCommit) return
    setWorking(true)
    try {
      const safety = await createFullBackup(props.snapshot)
      downloadBlob(safety, backupFilename('jlt-safety-before-apkg'))
      await replaceCollection(candidate)
      await props.onChanged()
      setStatus(candidate.report.canEnterLive
        ? 'Collection replaced atomically. Validated live mode is active.'
        : 'Collection replaced atomically. Permanent Study remains locked because exact scheduling validation did not pass.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Replacement failed safely; the existing collection remains intact.')
    } finally {
      setWorking(false)
    }
  }

  const report = candidate?.report
  return (
    <main className="management-shell">
      <header className="management-header"><button type="button" onClick={props.onBack}>Back</button><div><span>Collection</span><h1>Import Anki package</h1></div></header>
      <section className="management-panel import-intro">
        <p>The APKG is decoded only on this device. Replacement is atomic and starts with a downloadable full safety backup.</p>
        <button className="primary-action" type="button" disabled={working} onClick={() => input.current?.click()}>Choose .apkg</button>
        <input ref={input} hidden type="file" accept=".apkg,application/zip" onChange={(event) => void inspect(event.target.files?.[0])} />
        {status && <p className="management-status" role="status">{status}</p>}
      </section>
      {report && (
        <section className="management-panel import-report">
          <h2>Import Validation Report</h2>
          <dl className="report-grid">
            <div><dt>Package format</dt><dd>{report.packageVersion}</dd></div>
            <div><dt>Decks</dt><dd>{report.decks}</dd></div>
            <div><dt>Note types</dt><dd>{report.noteTypes}</dd></div>
            <div><dt>Notes</dt><dd>{report.notes}</dd></div>
            <div><dt>Cards</dt><dd>{report.cards}</dd></div>
            <div><dt>Review log</dt><dd>{report.reviewLogEntries}</dd></div>
            <div><dt>Media</dt><dd>{report.mediaFiles}</dd></div>
            <div><dt>Suspended</dt><dd>{report.suspendedCards}</dd></div>
            <div><dt>Buried</dt><dd>{report.buriedCards}</dd></div>
            <div><dt>New / learning / review / relearning</dt><dd>{report.newCards} / {report.learningCards} / {report.reviewCards} / {report.relearningCards}</dd></div>
            <div><dt>Exact / inexact mature</dt><dd>{report.exactMatureCards} / {report.inexactCards}</dd></div>
            <div><dt>Missing memory / invalid parameters</dt><dd>{report.missingMemoryStateCards} / {report.invalidParameterCards}</dd></div>
            <div><dt>Scheduling fidelity</dt><dd>{report.schedulingFidelity.replaceAll('_', ' ')}</dd></div>
            <div><dt>Live gate</dt><dd>{report.canEnterLive ? 'Passed' : 'Not passed'}</dd></div>
          </dl>
          {report.warnings.map((warning) => <p className="report-warning" key={warning}>{warning}</p>)}
          {report.errors.map((error) => <p className="report-error" key={error}>{error}</p>)}
          <details><summary>Learning-role assignments</summary><pre>{JSON.stringify(report.roleAssignments, null, 2)}</pre></details>
          <button className="danger-action" type="button" disabled={!report.canCommit || working} onClick={() => void commit()}>Replace current collection from APKG</button>
        </section>
      )}
    </main>
  )
}
