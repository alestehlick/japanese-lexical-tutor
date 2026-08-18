import { useRef, useState } from 'react'
import { unzipSync } from 'fflate'
import { isAudioFilename, matchMediaFiles, type MediaMatchReport } from '../collection/media'
import type { CollectionSnapshot, MediaAssetRecord } from '../collection/types'
import { deleteMediaAsset, saveMediaAssets, saveNote } from '../persistence/collectionDb'

async function filesFromSelection(files: File[]): Promise<Array<{ filename: string; bytes: Uint8Array; mimeType?: string }>> {
  const output: Array<{ filename: string; bytes: Uint8Array; mimeType?: string }> = []
  for (const file of files) {
    if (file.name.toLowerCase().endsWith('.zip')) {
      const archive = unzipSync(new Uint8Array(await file.arrayBuffer()))
      for (const [name, bytes] of Object.entries(archive)) {
        const filename = name.replace(/\\/g, '/').split('/').pop() ?? name
        if (filename && isAudioFilename(filename)) output.push({ filename, bytes })
      }
    } else if (isAudioFilename(file.name)) {
      output.push({ filename: file.name, bytes: new Uint8Array(await file.arrayBuffer()), mimeType: file.type })
    }
  }
  return output
}

export default function MediaScreen(props: { snapshot: CollectionSnapshot; onBack: () => void; onChanged: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null)
  const [report, setReport] = useState<MediaMatchReport | null>(null)
  const [status, setStatus] = useState('')
  const [working, setWorking] = useState(false)
  const referencedNames = new Set(props.snapshot.cards.flatMap((card) => [...card.promptRequiredMedia, ...card.supplementaryMedia].map((name) => name.toLowerCase())))
  const promptNames = new Set(props.snapshot.cards.flatMap((card) => card.promptRequiredMedia.map((name) => name.toLowerCase())))
  const availableNames = new Set(props.snapshot.media.map((asset) => asset.filename.toLowerCase()))
  const missing = [...promptNames].filter((name) => !availableNames.has(name))
  const referenced = props.snapshot.media.filter((asset) => referencedNames.has(asset.filename.toLowerCase()))
  const automatic = props.snapshot.media.filter((asset) => asset.bindings.some((binding) => binding.matchedBy !== 'manual'))
  const manual = props.snapshot.media.filter((asset) => asset.bindings.some((binding) => binding.matchedBy === 'manual'))

  async function inspect(files: File[]) {
    setWorking(true)
    try {
      const candidates = await filesFromSelection(files)
      if (!candidates.length) throw new Error('No supported audio files were found.')
      const matched = await matchMediaFiles({ files: candidates, notes: props.snapshot.notes, noteTypes: props.snapshot.noteTypes, cards: props.snapshot.cards, existingAssets: props.snapshot.media, namingRules: props.snapshot.settings.mediaNamingRules })
      setReport(matched)
      setStatus('Review the audio match report before importing.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Audio inspection failed.')
    } finally {
      setWorking(false)
      if (input.current) input.current.value = ''
    }
  }

  async function commit() {
    if (!report) return
    setWorking(true)
    try {
      await saveMediaAssets(report.assets)
      await props.onChanged()
      setStatus(`Imported ${report.assets.length} audio file(s); matching missing-media cards were re-evaluated.`)
      setReport(null)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Audio import failed safely.')
    } finally {
      setWorking(false)
    }
  }

  async function remove(asset: MediaAssetRecord) {
    const uses = props.snapshot.cards.filter((card) => [...card.promptRequiredMedia, ...card.supplementaryMedia].some((name) => name.toLowerCase() === asset.filename.toLowerCase())).length
    const promptUses = props.snapshot.cards.filter((card) => card.promptRequiredMedia.some((name) => name.toLowerCase() === asset.filename.toLowerCase())).length
    if (!window.confirm(`Delete ${asset.filename}? ${uses} card(s) reference this filename; ${promptUses} prompt(s) will become blocked.`)) return
    await deleteMediaAsset(asset.id)
    await props.onChanged()
  }

  async function manuallyAssign(asset: MediaAssetRecord, noteId: string) {
    if (!noteId) return
    const note = props.snapshot.notes.find((candidate) => candidate.id === noteId)
    const noteType = note && props.snapshot.noteTypes.find((candidate) => candidate.id === note.noteTypeId)
    if (!note || !noteType) return
    const preferredName = asset.filename.toLowerCase().includes('listening') ? 'ListeningAudioFilename' : 'WordAudioFilename'
    const targetField = noteType.fields.find((field) => field.name === preferredName)
      ?? noteType.fields.find((field) => /audio.*filename|filename.*audio/i.test(field.name))
    if (!targetField) {
      setStatus('This note type has no filename field to receive a manual audio assignment.')
      return
    }
    const fields = [...note.fields]
    fields[targetField.ordinal] = asset.filename
    await saveNote({ ...note, fields })
    const updated = { ...asset, bindings: [...asset.bindings.filter((binding) => binding.matchedBy !== 'manual'), { noteId, fieldName: targetField.name, kind: 'manual' as const, matchedBy: 'manual' as const }] }
    await saveMediaAssets([updated])
    await props.onChanged()
    setStatus(`${asset.filename} manually assigned.`)
  }

  return (
    <main className="management-shell wide-management">
      <header className="management-header"><button type="button" onClick={props.onBack}>Back</button><div><span>Collection</span><h1>Media</h1></div></header>
      <section className="management-panel media-summary"><div><strong>{props.snapshot.media.length}</strong><span>Total assets</span></div><div><strong>{referenced.length}</strong><span>Referenced</span></div><div><strong>{props.snapshot.media.length - referenced.length}</strong><span>Unreferenced</span></div><div><strong>{missing.length}</strong><span>Missing prompt files</span></div><div><strong>{automatic.length}</strong><span>Automatically matched</span></div><div><strong>{manual.length}</strong><span>Manually assigned</span></div></section>
      <section className="management-panel"><div className="panel-title-row"><div><h2>Import Audio</h2><p>Choose one file, multiple files, or a ZIP. MP3, M4A, AAC, OGG, WAV, WebM, and FLAC are accepted.</p></div><button className="primary-action" type="button" disabled={working} onClick={() => input.current?.click()}>Choose audio</button></div><input ref={input} hidden multiple type="file" accept="audio/*,.mp3,.m4a,.aac,.ogg,.oga,.wav,.webm,.flac,.zip" onChange={(event) => void inspect([...event.target.files ?? []])} />
        {report && <div className="match-report"><h3>Match report</h3><dl className="report-grid"><div><dt>Files</dt><dd>{report.assets.length}</dd></div><div><dt>Exact field</dt><dd>{report.exact}</dd></div><div><dt>StableID rule</dt><dd>{report.stableId}</dd></div><div><dt>Card ID rule</dt><dd>{report.cardId}</dd></div><div><dt>Unmatched</dt><dd>{report.unmatched.length}</dd></div><div><dt>Ambiguous</dt><dd>{report.ambiguous.length}</dd></div><div><dt>Replacements</dt><dd>{report.collisions.length}</dd></div></dl>{report.ambiguous.length > 0 && <p className="report-error">Ambiguous files were preserved without automatic assignment: {report.ambiguous.join(', ')}</p>}<button className="primary-action" type="button" disabled={working} onClick={() => void commit()}>Import these files</button></div>}
        {status && <p className="management-status" role="status">{status}</p>}
      </section>
      {missing.length > 0 && <section className="management-panel"><h2>Missing prompt-required files</h2><div className="token-list">{missing.map((name) => <code key={name}>{name}</code>)}</div></section>}
      <section className="management-panel table-panel"><h2>Library</h2><div className="table-scroll"><table><thead><tr><th>Filename</th><th>Size</th><th>SHA-256</th><th>Used by</th><th>Match</th><th>Manual assignment</th><th></th></tr></thead><tbody>{props.snapshot.media.map((asset) => {
        const cards = props.snapshot.cards.filter((card) => [...card.promptRequiredMedia, ...card.supplementaryMedia].some((name) => name.toLowerCase() === asset.filename.toLowerCase()))
        return <tr key={asset.id}><td>{asset.filename}</td><td>{Math.round(asset.byteSize / 1024)} KB</td><td><code>{asset.sha256.slice(0, 12)}…</code></td><td>{cards.length}</td><td>{[...new Set(asset.bindings.map((binding) => binding.matchedBy))].join(', ') || 'unmatched'}</td><td><select aria-label={`Assign ${asset.filename}`} defaultValue="" onChange={(event) => void manuallyAssign(asset, event.target.value)}><option value="">Choose note…</option>{props.snapshot.notes.slice(0, 1000).map((note) => <option key={note.id} value={note.id}>{note.stableId ?? note.sortField ?? note.id}</option>)}</select></td><td><button className="danger-text" type="button" onClick={() => void remove(asset)}>Delete</button></td></tr>
      })}</tbody></table></div></section>
    </main>
  )
}
