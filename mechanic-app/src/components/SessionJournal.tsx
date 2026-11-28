import { useState, type FormEvent } from 'react'
import { ChevronRight, ClipboardCheck, History } from 'lucide-react'
import { outcomes, reasons, type Feedback, type FeedbackInput, type JournalEntry } from '../lib/journal'
import type { RankedChunk } from '../lib/engine'

const time = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' })

export function FeedbackForm({ previous, disabled, onSave }: { previous?: Feedback; disabled: boolean; onSave: (value: FeedbackInput) => void }) {
  const [outcome, setOutcome] = useState<FeedbackInput['outcome'] | ''>(previous?.outcome ?? '')
  const [reason, setReason] = useState<FeedbackInput['reason']>(previous?.reason ?? '')
  const [note, setNote] = useState(previous?.note ?? '')

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!outcome || disabled) return
    onSave({ outcome, reason: outcome === 'mismatch' ? reason : '', note: note.trim() })
  }

  return (
    <details className="session-panel">
      <summary><span className="session-icon"><ClipboardCheck size={19}/></span><span className="session-label"><strong>Отметить итог проверки</strong><small>{previous ? outcomes[previous.outcome] : 'Подтвердилось ли отклонение?'}</small></span><ChevronRight className="session-chevron" size={19}/></summary>
      <form className="feedback-form" onSubmit={submit}>
        <p>Подтвердился ли результат после проверки на машине?</p>
        <fieldset>
          <legend className="sr-only">Результат проверки</legend>
          {Object.entries(outcomes).map(([value, label]) => (
            <label className="feedback-option" key={value}>
              <input type="radio" name="outcome" value={value} checked={outcome === value} onChange={() => setOutcome(value as keyof typeof outcomes)}/>
              {label}
            </label>
          ))}
        </fieldset>
        {outcome === 'mismatch' && (
          <label>Где возникло расхождение?
            <select required value={reason} onChange={event => setReason(event.target.value as FeedbackInput['reason'])}>
              <option value="">Выберите причину</option>
              {Object.entries(reasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        )}
        <label>Что обнаружили на машине? <span>Необязательно</span>
          <textarea value={note} onChange={event => setNote(event.target.value)} rows={2} maxLength={2000}/>
        </label>
        <button className="feedback-save" disabled={disabled || !outcome || (outcome === 'mismatch' && !reason)}>{previous ? 'Обновить итог' : 'Сохранить итог'}</button>
      </form>
    </details>
  )
}

function Evidence({ sources }: { sources: RankedChunk[] }) {
  if (!sources.length) return null
  return (
    <div className="journal-evidence">
      {sources.map(source => (
        <details key={source.id}>
          <summary>{source.manual}, PDF {source.pdfPage}</summary>
          <blockquote>{source.text}</blockquote>
        </details>
      ))}
    </div>
  )
}

function EntryDetails({ event }: { event: JournalEntry }) {
  switch (event.kind) {
    case 'diagnosis':
      return <>
        <strong>Результат диагностики · запись {event.id}</strong>
        <p>{event.message}</p>
        <details className="journal-evidence"><summary>Исходный результат</summary><pre>{JSON.stringify(event.result, null, 2)}</pre></details>
        <Evidence sources={event.sources}/>
      </>
    case 'diagnosisError':
      return <><strong>Ошибка получения результата диагностики</strong><p>{event.message}</p></>
    case 'question':
      return <><strong>{event.question}</strong><p>{event.answer}</p><Evidence sources={event.sources}/></>
    case 'ticketRequest':
      return <>
        <strong>Подтверждена отправка заявки</strong>
        <p><a href={`#journal-entry-${event.diagnosisId}`}>Результат диагностики · запись {event.diagnosisId}</a></p>
        <details className="journal-evidence"><summary>Отправленные поля</summary><pre>{JSON.stringify(event.payload, null, 2)}</pre></details>
      </>
    case 'ticket':
      return <>
        <strong>{event.ticketId ? `Заявка ${event.ticketId}` : 'Результат отправки неизвестен'}</strong>
        <p>{event.message}</p>
        <p><a href={`#journal-entry-${event.requestId}`}>Подтверждение отправки · запись {event.requestId}</a></p>
      </>
    case 'feedback':
      return <>
        <strong>{outcomes[event.outcome]}</strong>
        <p><a href={`#journal-entry-${event.diagnosisId}`}>Результат диагностики · запись {event.diagnosisId}</a></p>
        {event.reason && <p>{reasons[event.reason]}</p>}
        {event.note && <p>{event.note}</p>}
      </>
  }
}

export function SessionJournal({ events, initiallyOpen }: { events: JournalEntry[]; initiallyOpen: boolean }) {
  if (!events.length) return null
  return (
    <details className="session-panel" id="session-journal" open={initiallyOpen || undefined}>
      <summary><span className="session-icon"><History size={19}/></span><span className="session-label"><strong>Журнал проверки</strong><small>Результаты, вопросы и заявки · {events.length}</small></span><ChevronRight className="session-chevron" size={19}/></summary>
      <ol className="session-timeline">
        {events.map(event => (
          <li key={event.id} id={`journal-entry-${event.id}`}>
            <time dateTime={event.at}>{time.format(new Date(event.at))}</time>
            <EntryDetails event={event}/>
          </li>
        ))}
      </ol>
    </details>
  )
}
