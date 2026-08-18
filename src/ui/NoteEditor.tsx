import { useMemo, useState } from 'react'
import type { CollectionSnapshot, NoteRecord } from '../collection/types'
import { deleteNote, getCollectionSnapshot, saveCard, saveNote } from '../persistence/collectionDb'

function emptyNote(snapshot: CollectionSnapshot): NoteRecord {
  const noteType = snapshot.noteTypes.find((value) => !value.archivedAt)
  if (!noteType || noteType.archivedAt) throw new Error('Create an active note type before adding a note.')
  return {
    id: `note:user:${crypto.randomUUID()}`,
    noteTypeId: noteType.id,
    fields: noteType.fields.map(() => ''),
    tags: [],
    sortField: '',
    flags: 0,
    source: 'user',
  }
}

export default function NoteEditor(props: {
  snapshot: CollectionSnapshot
  initial?: NoteRecord
  onSaved: () => Promise<void>
  onClose?: () => void
}) {
  const [note, setNote] = useState<NoteRecord>(() => structuredClone(props.initial ?? emptyNote(props.snapshot)))
  const [sourceMode, setSourceMode] = useState(false)
  const [deckId, setDeckId] = useState(() => props.snapshot.cards.find((card) => card.noteId === note.id)?.deckId ?? props.snapshot.decks[0]?.id ?? '')
  const [status, setStatus] = useState('')
  const noteType = props.snapshot.noteTypes.find((candidate) => candidate.id === note.noteTypeId)
  const existing = Boolean(props.initial)
  const title = useMemo(() => existing ? note.stableId || note.sortField || 'Edit note' : 'Add Note', [existing, note.sortField, note.stableId])

  if (!noteType) return <div className="management-panel">The selected note type is missing.</div>
  const activeNoteType = noteType

  function updateField(ordinal: number, value: string) {
    const fields = [...note.fields]
    fields[ordinal] = value
    const stableField = activeNoteType.fields.find((field) => field.name === 'StableID')
    const sortField = activeNoteType.fields[activeNoteType.sortFieldOrdinal]
    setNote({
      ...note,
      fields,
      stableId: stableField ? fields[stableField.ordinal]?.trim() || undefined : undefined,
      sortField: sortField ? fields[sortField.ordinal] ?? '' : fields[0] ?? '',
    })
  }

  function changeNoteType(nextId: string) {
    const next = props.snapshot.noteTypes.find((candidate) => candidate.id === nextId)
    if (!next || next.id === note.noteTypeId) return
    if (existing && !window.confirm('Change note type and map fields with matching names? Unmatched values will be dropped.')) return
    const byName = new Map(activeNoteType.fields.map((field) => [field.name, note.fields[field.ordinal] ?? '']))
    const fields = next.fields.map((field) => byName.get(field.name) ?? '')
    setNote({ ...note, noteTypeId: next.id, fields, stableId: fields[next.fields.find((field) => field.name === 'StableID')?.ordinal ?? -1] || undefined, sortField: fields[next.sortFieldOrdinal] ?? fields[0] ?? '' })
  }

  async function persist() {
    try {
      await saveNote(note)
      const fresh = await getCollectionSnapshot({ includeMedia: false, testOverlay: false })
      await Promise.all(fresh.cards.filter((card) => card.noteId === note.id && card.deckId !== deckId).map((card) => saveCard({ ...card, deckId }, 'authoring')))
      setStatus('Note saved. Generated cards were reconciled without resetting surviving schedules.')
      await props.onSaved()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Note could not be saved.')
    }
  }

  async function remove() {
    if (!existing || !window.confirm('Remove this note and its cards from active study? Existing scheduling and review history will remain preserved as archived history.')) return
    await deleteNote(note.id)
    await props.onSaved()
    props.onClose?.()
  }

  async function duplicate() {
    const copy = { ...structuredClone(note), id: `note:user:${crypto.randomUUID()}`, ankiId: undefined, ankiGuid: undefined, stableId: undefined, source: 'user' as const }
    const stable = activeNoteType.fields.find((field) => field.name === 'StableID')
    if (stable) copy.fields[stable.ordinal] = ''
    setNote(copy)
    setStatus('Editing a duplicate. Supply a unique StableID if this note type uses one, then save.')
  }

  return (
    <section className="management-panel note-editor">
      {props.snapshot.settings.installationMode === 'test' && <p className="management-status">Authoring edits are permanent collection changes. Only reviewer scheduling is disposable in Test mode.</p>}
      <div className="panel-title-row"><h2>{title}</h2><button type="button" onClick={() => setSourceMode((value) => !value)}>{sourceMode ? 'Ordinary fields' : 'HTML / source'}</button></div>
      <div className="form-grid two-column">
        <label><span>Note type</span><select value={note.noteTypeId} onChange={(event) => changeNoteType(event.target.value)}>{props.snapshot.noteTypes.filter((value) => !value.archivedAt).map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}</select></label>
        <label><span>Deck</span><select value={deckId} onChange={(event) => setDeckId(event.target.value)}>{props.snapshot.decks.map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}</select></label>
      </div>
      <div className="field-editor-list">
        {activeNoteType.fields.map((field) => (
          <label key={field.id} className="field-editor"><span>{field.name}</span>
            {sourceMode ? (
              <textarea className="source-editor" value={note.fields[field.ordinal] ?? ''} onChange={(event) => updateField(field.ordinal, event.target.value)} />
            ) : (
              <div className="rich-field" contentEditable suppressContentEditableWarning onBlur={(event) => updateField(field.ordinal, event.currentTarget.innerHTML)} dangerouslySetInnerHTML={{ __html: note.fields[field.ordinal] ?? '' }} />
            )}
          </label>
        ))}
      </div>
      <label className="field-editor"><span>Tags</span><input value={note.tags.join(' ')} onChange={(event) => setNote({ ...note, tags: event.target.value.trim().split(/\s+/).filter(Boolean) })} /></label>
      <div className="form-actions"><button className="primary-action" type="button" onClick={() => void persist()}>Save</button>{existing && <button type="button" onClick={() => void duplicate()}>Duplicate</button>}{existing && <button className="danger-text" type="button" onClick={() => void remove()}>Delete note</button>}</div>
      {status && <p className="management-status" role="status">{status}</p>}
    </section>
  )
}
