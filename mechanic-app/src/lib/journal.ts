import type { RankedChunk, Session } from './engine'

export type TicketPayload = {
  vehicle_id: string
  session_id: string
  anomaly_type: string
  conclusion: string
  urgency: string
  operations: string[]
  spare_parts: string[]
  references: { manual: string; pdf_page: number }[]
}

export const outcomes = {
  confirmed: 'Подтвердилось',
  mismatch: 'Не подтвердилось',
  inconclusive: 'Не удалось проверить',
}

export const reasons = {
  signal: 'Отклонение или узел',
  manual: 'Руководство или страница',
  recommendation: 'Рекомендация по проверке',
  ticket: 'Данные заявки',
  unknown: 'Пока неясно',
}

type Entry =
  | { kind: 'diagnosis'; result: Session; message: string; sources: RankedChunk[] }
  | { kind: 'diagnosisError'; message: string }
  | { kind: 'question'; question: string; answer: string; sources: RankedChunk[] }
  | { kind: 'ticketRequest'; diagnosisId: number; payload: TicketPayload }
  | { kind: 'ticket'; requestId: number; ticketId: string | null; message: string }
  | { kind: 'feedback'; diagnosisId: number; outcome: keyof typeof outcomes; reason: keyof typeof reasons | ''; note: string }

export type JournalEntry = Entry & { id: number; at: string }
export type Journal = Record<string, JournalEntry[]>
export type Feedback = Extract<JournalEntry, { kind: 'feedback' }>
export type FeedbackInput = Omit<Feedback, 'id' | 'at' | 'kind' | 'diagnosisId'>

export const journalStorageKey = 'mechanic.journal.v1'

export function sessionKey(vehicleId: string, sessionId: string) {
  return `${vehicleId}/${sessionId}`
}

export function loadJournal(): Journal {
  try {
    const value = JSON.parse(localStorage.getItem(journalStorageKey) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

export function addEntry(journal: Journal, key: string, entry: Entry): Journal {
  const events = journal[key] ?? []
  return { ...journal, [key]: [...events, { ...entry, id: events.length + 1, at: new Date().toISOString() }] }
}

export function latestFeedback(events: JournalEntry[]) {
  const diagnosis = events.filter(event => event.kind === 'diagnosis').at(-1)
  return events.filter(event => event.kind === 'feedback').filter(event => event.diagnosisId === diagnosis?.id).at(-1)
}
