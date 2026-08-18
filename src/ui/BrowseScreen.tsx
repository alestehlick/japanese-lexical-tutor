import { useMemo, useState } from 'react'
import { createSchedulerState } from '../fsrs/adapter'
import type { CardRecord, CollectionSnapshot } from '../collection/types'
import { saveCard } from '../persistence/collectionDb'
import NoteEditor from './NoteEditor'
import { TemplateFrame } from './TemplateFrame'
import { cardOperationalStatus } from '../collection/cardState'

export default function BrowseScreen(props: { snapshot: CollectionSnapshot; onBack: () => void; onChanged: () => Promise<void> }) {
  const [query, setQuery] = useState('')
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null)
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null)
  const [previewSide, setPreviewSide] = useState<'front' | 'back'>('front')
  const [status, setStatus] = useState('')
  const { noteTypeById, deckById, cardByNote } = useMemo(() => {
    const noteTypes = new Map(props.snapshot.noteTypes.map((value) => [value.id, value]))
    const decks = new Map(props.snapshot.decks.map((value) => [value.id, value]))
    const cards = new Map<string, CardRecord[]>()
    props.snapshot.cards.filter((card) => !card.archivedAt).forEach((card) => cards.set(card.noteId, [...(cards.get(card.noteId) ?? []), card]))
    return { noteTypeById: noteTypes, deckById: decks, cardByNote: cards }
  }, [props.snapshot.cards, props.snapshot.decks, props.snapshot.noteTypes])
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    if (!needle) return props.snapshot.notes.filter((note) => !note.archivedAt)
    return props.snapshot.notes.filter((note) => !note.archivedAt && (() => {
      const noteType = noteTypeById.get(note.noteTypeId)
      const cards = cardByNote.get(note.id) ?? []
      const haystack = [note.id, note.ankiId, note.ankiGuid, note.stableId, note.sortField, noteType?.name, note.tags.join(' '), ...note.fields, ...cards.flatMap((card) => [card.id, card.ankiId, card.state, cardOperationalStatus(card), card.learningRole, deckById.get(card.deckId)?.name])].filter(Boolean).join('\n').toLocaleLowerCase()
      return haystack.includes(needle)
    })())
  }, [cardByNote, deckById, noteTypeById, props.snapshot.notes, query])
  const selectedNote = props.snapshot.notes.find((note) => note.id === selectedNoteId)
  const selectedCard = props.snapshot.cards.find((card) => card.id === selectedCardId)
  const selectedCardNote = selectedCard ? props.snapshot.notes.find((note) => note.id === selectedCard.noteId) : undefined
  const selectedCardType = selectedCardNote ? noteTypeById.get(selectedCardNote.noteTypeId) : undefined

  async function updateCard(card: CardRecord, message: string, intent: 'state' | 'authoring' = 'state') {
    try {
      await saveCard(card, intent)
      setStatus(message)
      await props.onChanged()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Card update failed.')
    }
  }

  function forget(card: CardRecord) {
    if (!window.confirm('Forget this card and reset it to new? Its immutable review events will remain in history.')) return
    const now = new Date()
    void updateCard({ ...card, state: 'new', dueAt: now.toISOString(), dueSort: now.getTime(), fsrsState: createSchedulerState(card.id, now).card, importedScheduling: undefined }, 'Card reset to new; review history was retained.')
  }

  return (
    <main className="management-shell wide-management">
      <header className="management-header"><button type="button" onClick={props.onBack}>Back</button><div><span>Collection</span><h1>Browse</h1></div></header>
      {props.snapshot.settings.installationMode === 'test' && <p className="management-status">Test mode: authoring edits are permanent. Reviewer scheduling is disposable; card-state controls are disabled here to avoid ambiguity.</p>}
      <section className="management-panel browse-controls"><label><span>Search notes and cards</span><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ID, StableID, tag, field, deck, state…" /></label><strong>{filtered.length}</strong></section>
      <section className="management-panel table-panel">
        <div className="table-scroll"><table><thead><tr><th>Note / Anki ID</th><th>StableID</th><th>Target / sort field</th><th>Note type</th><th>Deck</th><th>Tags</th><th>Cards</th></tr></thead>
          <tbody>{filtered.slice(0, 500).map((note) => {
            const cards = cardByNote.get(note.id) ?? []
            return <tr key={note.id} className={selectedNoteId === note.id ? 'selected-row' : ''} onClick={() => { setSelectedNoteId(note.id); setSelectedCardId(cards[0]?.id ?? null) }}><td><code>{note.ankiId ?? note.id}</code></td><td>{note.stableId ?? '—'}</td><td dangerouslySetInnerHTML={{ __html: note.sortField || '—' }} /><td>{noteTypeById.get(note.noteTypeId)?.name}</td><td>{[...new Set(cards.map((card) => deckById.get(card.deckId)?.name))].join(', ')}</td><td>{note.tags.join(' ')}</td><td>{cards.length}</td></tr>
          })}</tbody>
        </table></div>
      </section>
      {selectedNote && <NoteEditor key={selectedNote.id} snapshot={props.snapshot} initial={selectedNote} onSaved={props.onChanged} onClose={() => setSelectedNoteId(null)} />}
      {selectedNote && (
        <section className="management-panel card-inspector"><h2>Cards</h2>
          <div className="card-tab-row">{(cardByNote.get(selectedNote.id) ?? []).map((card) => <button className={card.id === selectedCardId ? 'active' : ''} type="button" key={card.id} onClick={() => setSelectedCardId(card.id)}>{noteTypeById.get(selectedNote.noteTypeId)?.templates.find((template) => template.id === card.templateId)?.name ?? card.templateOrdinal}</button>)}</div>
          {selectedCard && selectedCardNote && selectedCardType && (
            <div className="card-inspector-grid">
              <div className="card-operations">
                <dl className="compact-details"><dt>Card ID</dt><dd>{selectedCard.ankiId ?? selectedCard.id}</dd><dt>State</dt><dd>{selectedCard.state}</dd><dt>Operational status</dt><dd>{cardOperationalStatus(selectedCard)}</dd><dt>Role</dt><dd>{selectedCard.learningRole}</dd><dt>Flag</dt><dd>{selectedCard.flags & 7}</dd></dl>
                <div className="operation-row">
                  <button type="button" disabled={props.snapshot.settings.installationMode === 'test'} onClick={() => void updateCard({ ...selectedCard, userSuspended: !selectedCard.userSuspended }, selectedCard.userSuspended ? 'Card unsuspended; its preserved due state is unchanged.' : 'Card suspended; its due state is preserved.')}>{selectedCard.userSuspended ? 'Unsuspend' : 'Suspend'}</button>
                  <button type="button" disabled={props.snapshot.settings.installationMode === 'test'} onClick={() => {
                    const buried = selectedCard.sessionBuried || Boolean(selectedCard.importedBuried)
                    void updateCard(
                      buried
                        ? { ...selectedCard, sessionBuried: false, importedBuried: false }
                        : { ...selectedCard, sessionBuried: true },
                      buried ? 'Card unburied explicitly; its preserved due state is unchanged.' : 'Card buried for this app session; its due state is preserved.',
                    )
                  }}>{selectedCard.sessionBuried || selectedCard.importedBuried ? 'Unbury' : 'Bury'}</button>
                  <select aria-label="Flag" value={selectedCard.flags & 7} onChange={(event) => void updateCard({ ...selectedCard, flags: (selectedCard.flags & ~7) | Number(event.target.value) }, 'Flag updated.', 'authoring')}><option value="0">No flag</option>{[1,2,3,4,5,6,7].map((value) => <option key={value} value={value}>Flag {value}</option>)}</select>
                </div>
                <label><span>Deck</span><select value={selectedCard.deckId} onChange={(event) => void updateCard({ ...selectedCard, deckId: event.target.value }, 'Card moved to another deck.', 'authoring')}>{props.snapshot.decks.map((deck) => <option key={deck.id} value={deck.id}>{deck.name}</option>)}</select></label>
                <label><span>Due</span><input disabled={props.snapshot.settings.installationMode === 'test'} type="datetime-local" value={new Date(selectedCard.dueAt).toISOString().slice(0,16)} onChange={(event) => { const due = new Date(event.target.value); const iso = due.toISOString(); void updateCard({ ...selectedCard, dueAt: iso, dueSort: due.getTime(), fsrsState: selectedCard.fsrsState ? { ...selectedCard.fsrsState, due: iso } : undefined, manualDueOverrideAt: new Date().toISOString() }, 'Due state deliberately overridden; scheduler due was updated coherently.') }} /></label>
                <button className="danger-text" type="button" disabled={props.snapshot.settings.installationMode === 'test'} onClick={() => forget(selectedCard)}>Forget / reset to new</button>
                <details><summary>Scheduler state</summary><pre>{JSON.stringify({ imported: selectedCard.importedScheduling, fsrs: selectedCard.fsrsState }, null, 2)}</pre></details>
              </div>
              <div className="card-preview"><div className="preview-tabs"><button type="button" className={previewSide === 'front' ? 'active' : ''} onClick={() => setPreviewSide('front')}>Front</button><button type="button" className={previewSide === 'back' ? 'active' : ''} onClick={() => setPreviewSide('back')}>Back</button></div><TemplateFrame card={selectedCard} note={selectedCardNote} noteType={selectedCardType} deck={deckById.get(selectedCard.deckId)} media={props.snapshot.media} side={previewSide} /></div>
            </div>
          )}
        </section>
      )}
      {status && <p className="management-status floating-status" role="status">{status}</p>}
    </main>
  )
}
