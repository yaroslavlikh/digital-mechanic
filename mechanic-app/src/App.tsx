import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Activity, AlertTriangle, ArrowRight, BookOpen, Check, CheckCircle2, ChevronRight, CircleGauge, ClipboardCheck, FileText, Gauge, History, Menu, MessageSquareText, Send, ShieldCheck, Truck, Wrench, X, XCircle } from 'lucide-react'
import { FeedbackForm, SessionJournal } from './components/SessionJournal'
import { diagnosticPolicy, latestSession, mlTool, ragTool, toirTool, urgencyFor, vehicles, type Session, type Vehicle } from './lib/engine'
import { validateEvidenceSet } from './lib/graph'
import { addEntry, journalStorageKey, latestFeedback, loadJournal, outcomes, reasons, sessionKey, type FeedbackInput, type JournalEntry, type TicketPayload } from './lib/journal'
import './App.css'

type Mode = 'mechanic' | 'fleet'
type Msg = { id: string; role: 'agent' | 'user'; text: string; kind?: 'normal' | 'anomaly' | 'failed'; result?: Session }
type Ticket = { ticket_id: string; vehicle_id: string; session_id: string; createdAt: string }
const initialVehicle = vehicles.find(v => v.vehicle_id === 'E549YT198') || vehicles[0]
const initialSession = initialVehicle.sessions.find(s => s.session_id === 'S-0011') || latestSession(initialVehicle)
const statusText = { normal: 'Норма', anomaly: 'Отклонение', check_failed: 'Сбой записи' }
const operationalState = (s:Session) => s.status === 'anomaly' && (s.anomaly_score ?? 0) >= .7 ? 'quarantine' : s.status === 'normal' ? 'ready' : 'planned'

function savedTickets(): Ticket[] {
  try {
    const value = JSON.parse(localStorage.getItem('mechanic.tickets') || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function chatMessages(events: JournalEntry[], vehicle: Vehicle, sessionId: string): Msg[] {
  const messages: Msg[] = [{ id: 'intro', role: 'agent', text: `${vehicle.engine_model}. Выбрана сессия ${sessionId}. Можно получить результат диагностики.` }]
  for (const event of events) {
    if (event.kind === 'feedback') continue
    const userId = `${event.id}-user`
    const agentId = `${event.id}-agent`
    switch (event.kind) {
      case 'diagnosis':
        messages.push({ id: userId, role: 'user', text: 'Получить результат диагностики' })
        messages.push({
          id: agentId, role: 'agent', text: event.message,
          kind: event.result.status === 'check_failed' || event.result.signal_quality === 'bad' ? 'failed' : event.result.status,
          result: event.result,
        })
        break
      case 'diagnosisError':
        messages.push({ id: userId, role: 'user', text: 'Получить результат диагностики' })
        messages.push({ id: agentId, role: 'agent', text: event.message, kind: 'failed' })
        break
      case 'question':
        messages.push({ id: userId, role: 'user', text: event.question })
        messages.push({ id: agentId, role: 'agent', text: event.answer })
        break
      case 'ticket':
        messages.push({ id: agentId, role: 'agent', text: event.message, kind: event.ticketId ? undefined : 'failed' })
        break
    }
  }
  return messages
}

export default function App() {
  const [mode, setMode] = useState<Mode>('mechanic')
  const [navOpen, setNavOpen] = useState(false)
  const [vehicle, setVehicle] = useState<Vehicle>(initialVehicle)
  const [sessionId, setSessionId] = useState(initialSession.session_id)
  const [journal, setJournal] = useState(loadJournal)
  const journalRef = useRef(journal)
  const [storageError, setStorageError] = useState(false)
  const [sourceEvent, setSourceEvent] = useState<number | null>(null)
  const [selectedSource, setSelectedSource] = useState(0)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const requestInProgress = useRef(false)
  const [draftOpen, setDraftOpen] = useState(false)
  const [urgency, setUrgency] = useState('medium')
  const [conclusion, setConclusion] = useState('')
  const [legacyTickets] = useState(savedTickets)
  const [notice, setNotice] = useState('')
  const [openJournal, setOpenJournal] = useState(false)
  const [pendingClarification, setPendingClarification] = useState<{question:string}|null>(null)
  const [fleetFilter, setFleetFilter] = useState<'all'|'planned'|'quarantine'>('all')

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== journalStorageKey) return
      journalRef.current = loadJournal()
      setJournal(journalRef.current)
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  const key = sessionKey(vehicle.vehicle_id, sessionId)
  const events = journal[key] ?? []
  const diagnosticEvent = events.filter(event => event.kind === 'diagnosis' || event.kind === 'diagnosisError').at(-1)
  const currentResult = diagnosticEvent?.kind === 'diagnosis' ? diagnosticEvent : undefined
  const diagnosis = currentResult?.result
  const feedback = latestFeedback(events)
  const viewable = events.filter(event => event.kind === 'diagnosis' || event.kind === 'question')
  const lastSourceEvent = viewable.find(event => event.id === sourceEvent) ?? viewable.at(-1)
  const sources = lastSourceEvent?.sources ?? []
  const activeSource = sources[selectedSource] ?? sources[0]
  const trace = [
    diagnosticEvent && `${mlTool.name} → POST /diagnose`,
    lastSourceEvent && (lastSourceEvent.kind === 'question' || lastSourceEvent.result.status === 'anomaly')
      && `${ragTool.name} → ${sources.length} фрагментов показано`,
    events.some(event => event.kind === 'ticketRequest') && `${toirTool.name} → POST /tickets`,
  ].filter(Boolean)
  const messages = chatMessages(events, vehicle, sessionId)
  const session = vehicle.sessions.find(s => s.session_id === sessionId) || latestSession(vehicle)
  const history = vehicle.sessions.filter(s => new Date(session.checked_at).getTime() - new Date(s.checked_at).getTime() <= 31*86400000)
  const historyGrowth = history.length > 1 && (history.at(-1)!.anomaly_score ?? 0) > (history[0].anomaly_score ?? 0)
  const fleet = useMemo(() => vehicles.map(v => ({ vehicle: v, latest: latestSession(v) })), [])
  const fleetCounts = {
    ready: fleet.filter(x => operationalState(x.latest) === 'ready').length,
    planned: fleet.filter(x => operationalState(x.latest) === 'planned').length,
    quarantine: fleet.filter(x => operationalState(x.latest) === 'quarantine').length,
  }
  const visibleFleet = fleet.filter(x => fleetFilter === 'all' || operationalState(x.latest) === fleetFilter)
  const feedbackCases = Object.entries(journal).flatMap(([session, entries]) => {
    const review = entries.filter(event => event.kind === 'feedback').at(-1)
    return review ? [{ session, review }] : []
  }).sort((a, b) => b.review.at.localeCompare(a.review.at))
  const outcomeCounts = {
    confirmed: feedbackCases.filter(item => item.review.outcome === 'confirmed').length,
    mismatch: feedbackCases.filter(item => item.review.outcome === 'mismatch').length,
    inconclusive: feedbackCases.filter(item => item.review.outcome === 'inconclusive').length,
  }
  const reviewCount = outcomeCounts.confirmed + outcomeCounts.mismatch
  const tickets = [
    ...Object.entries(journal).flatMap(([session, entries]) => entries.flatMap(event =>
      event.kind === 'ticket' && event.ticketId
        ? [{ ticket_id: event.ticketId, vehicle_id: session.split('/')[0], session_id: session.split('/')[1], createdAt: event.at }]
        : [],
    )),
    ...legacyTickets,
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const requiredFacets = diagnosis?.anomaly_type === 'F02' ? ['value', 'procedure'] as const : ['procedure'] as const
  const evidenceGate = currentResult ? validateEvidenceSet(currentResult.sources, [...requiredFacets], diagnosis?.anomaly_title || '') : undefined
  const canDraft = diagnosis?.status === 'anomaly' && diagnosis.signal_quality !== 'bad' && diagnosticPolicy(diagnosis, vehicle) === 'okay' && !!diagnosis.anomaly_type && !!currentResult?.sources.length && evidenceGate?.status === 'sufficient'

  function notify(text: string) {
    setNotice(text)
    window.setTimeout(() => setNotice(''), 3500)
  }

  function record(entry: Parameters<typeof addEntry>[2]) {
    const next = addEntry(journalRef.current, key, entry)
    journalRef.current = next
    setJournal(next)
    try {
      localStorage.setItem(journalStorageKey, JSON.stringify(next))
      setStorageError(false)
      return true
    } catch {
      setStorageError(true)
      return false
    }
  }

  function resetFor(v: Vehicle, sid: string) {
    setVehicle(v)
    setSessionId(sid)
    setSourceEvent(null)
    setSelectedSource(0)
    setDraftOpen(false)
    setOpenJournal(false)
    setPendingClarification(null)
    setInput('')
  }

  async function diagnose() {
    if (requestInProgress.current) return
    requestInProgress.current = true
    setBusy(true)
    setSourceEvent(null)
    setSelectedSource(0)
    try {
      const result = await mlTool.diagnose(vehicle.vehicle_id, sessionId)
      if (result.session_id !== sessionId) throw new Error('Ответ относится к другой сессии')
      let message: string
      const policy = diagnosticPolicy(result, vehicle)
      if (result.status === 'check_failed' || result.signal_quality === 'bad') {
        message = 'Запись непригодна для анализа. Заключение о состоянии двигателя не формируется. Повторите запись.'
      } else if (result.status === 'normal') {
        message = 'Значимых отклонений в этой проверке не обнаружено. Продолжайте плановый контроль.'
      } else if (policy === 'incompatible') {
        message = `Ошибка модели: тип ${result.anomaly_type} «${result.anomaly_title}» несовместим с ${vehicle.engine_model} (${vehicle.fuel}). Диагноз по этому типу не ставится. Повторите проверку или проведите дефектовку; заявка до уточнения данных не оформляется.`
      } else if (policy === 'low_confidence') {
        message = `Низкая уверенность результата: confidence ${result.confidence?.toFixed(2)} ниже порога 0,50. Повторите проверку; заявка по этой записи не создаётся.`
      } else {
        message = `Предполагаемое отклонение: ${result.anomaly_title}. ${result.description} Для подтверждения нужна проверка на машине.`
      }
      const found = result.status === 'anomaly' && result.signal_quality !== 'bad' && policy === 'okay'
        ? result.sources ?? []
        : []
      record({ kind: 'diagnosis', result, message, sources: found })
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Ошибка соединения'
      record({ kind: 'diagnosisError', message: `Не удалось получить результат. ${detail}. Проверьте Python-агента и mock-сервисы, затем повторите запрос.` })
    } finally {
      requestInProgress.current = false
      setBusy(false)
    }
  }

  async function ask(event: FormEvent) {
    event.preventDefault()
    const question = input.trim()
    if (!question || requestInProgress.current) return
    setInput('')
    requestInProgress.current = true
    setBusy(true)
    try {
      const original = pendingClarification?.question || question
      const clarification = pendingClarification ? question : ''
      const result = await ragTool.search(`${original} ${diagnosis?.anomaly_title || ''}`, vehicle.engine_model, clarification)
      const answerGate = result.gate
      const answer = answerGate?.status === 'conflict'
        ? `Найдены противоречивые указания: ${answerGate.reason} Однозначный норматив не выбираю. Уточните применимость у ответственного специалиста.`
        : result.gate.status === 'sufficient' ? result.answer
        : result.needs_clarification ? `Оснований недостаточно. ${result.follow_up}` : `Данных недостаточно: ${result.gate.reason}. Точный ответ не формирую.`
      setPendingClarification(result.needs_clarification ? { question: original } : null)
      record({ kind: 'question', question, answer, sources: result.gate.status !== 'insufficient' ? result.sources : [] })
      setSourceEvent(null)
      setSelectedSource(0)
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Ошибка соединения'
      record({ kind: 'question', question, answer: `Поиск не выполнен: ${detail}. Проверьте Python-агента.`, sources: [] })
    } finally {
      requestInProgress.current = false
      setBusy(false)
    }
  }

  function saveFeedback(value: FeedbackInput) {
    if (requestInProgress.current || !currentResult || diagnosis?.status === 'check_failed' || diagnosis?.signal_quality === 'bad') return
    if (record({ kind: 'feedback', diagnosisId: currentResult.id, ...value })) notify('Итог сохранён в журнале сессии')
  }

  function openDraft() {
    if (!diagnosis || !canDraft) return
    setUrgency(urgencyFor(diagnosis))
    setConclusion(`${diagnosis.anomaly_title}: ${diagnosis.description}. Требуется подтверждение на дефектовке.`)
    setDraftOpen(true)
  }

  async function createTicket() {
    if (requestInProgress.current || !canDraft || !diagnosis?.anomaly_type || !currentResult || !conclusion.trim()) return
    const linkedSources = currentResult.sources.slice(0, 2)
    const payload: TicketPayload = {
      vehicle_id: vehicle.vehicle_id,
      session_id: sessionId,
      anomaly_type: diagnosis.anomaly_type,
      conclusion: conclusion.trim(),
      urgency,
      operations: linkedSources.map(source => `Проверить по руководству: ${source.manual}, PDF-стр. ${source.pdfPage}`),
      spare_parts: [],
      references: linkedSources.map(source => ({ manual: source.manual, pdf_page: source.pdfPage })),
    }
    requestInProgress.current = true
    setBusy(true)
    const requestId = (journalRef.current[key]?.length ?? 0) + 1
    record({ kind: 'ticketRequest', diagnosisId: currentResult.id, payload })
    try {
      const result = await toirTool.create(payload)
      const message = `Заявка ${result.ticket_id} создана в Mock ТОиР. Статус: ${result.status}.`
      record({ kind: 'ticket', requestId, ticketId: result.ticket_id, message })
      setDraftOpen(false)
      notify(`Заявка ${result.ticket_id} создана`)
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Ошибка соединения'
      const message = `Отправка заявки не подтверждена. ${detail}.`
      record({ kind: 'ticket', requestId, ticketId: null, message })
      notify(message)
    } finally {
      requestInProgress.current = false
      setBusy(false)
    }
  }

 return <div className="app">
  {storageError && <p className="journal-storage-error" role="alert">Браузер не сохранил журнал. Записи видны до закрытия вкладки.</p>}
  <header className="topbar"><button className="logo" onClick={()=>setMode('mechanic')}><span><Wrench size={21}/></span>ЦИФРОВОЙ МЕХАНИК</button><nav className={navOpen?'open':''}><button className={mode==='mechanic'?'active':''} onClick={()=>{setMode('mechanic');setNavOpen(false)}}><MessageSquareText size={17}/>Пост диагностики</button><button className={mode==='fleet'?'active':''} onClick={()=>{setMode('fleet');setNavOpen(false)}}><CircleGauge size={17}/>Главный механик</button></nav><div className="system-status"><i/>Mock-контур · НейроДВС</div><button className="menu" onClick={()=>setNavOpen(!navOpen)} aria-label="Меню">{navOpen?<X/>:<Menu/>}</button></header>
  {mode==='fleet'?<main className="fleet-page"><div className="page-heading"><div><p>УПРАВЛЕНИЕ ПАРКОМ</p><h1>Состояние автопарка</h1><span>Последняя проверка каждого ТС · 50 машин</span></div><div className="fleet-total"><strong>{vehicles.length}</strong><span>ТС под контролем</span></div></div><section className="fleet-stats"><button className="normal" onClick={()=>setFleetFilter('all')}><CheckCircle2/><strong>{fleetCounts.ready}</strong><span>Готовы к работе</span></button><button className={fleetFilter==='planned'?'anomaly selected':'anomaly'} onClick={()=>setFleetFilter(fleetFilter==='planned'?'all':'planned')}><AlertTriangle/><strong>{fleetCounts.planned}</strong><span>Требуют внимания · плановый контроль</span></button><button className={fleetFilter==='quarantine'?'failed selected':'failed'} onClick={()=>setFleetFilter(fleetFilter==='quarantine'?'all':'quarantine')}><XCircle/><strong>{fleetCounts.quarantine}</strong><span>В карантине · критические отклонения</span></button></section>
   <section className="fleet-review" aria-labelledby="review-title">
    <h2 id="review-title">Итоги проверок на машинах</h2>
    <p><strong>{reviewCount ? `${Math.round(outcomeCounts.confirmed / reviewCount * 100)}% подтверждений` : 'Пока нет однозначных итогов'}</strong>
      {reviewCount ? ` · ${outcomeCounts.confirmed} из ${reviewCount} проверенных сессий` : ''}
      {outcomeCounts.inconclusive ? ` · не удалось проверить: ${outcomeCounts.inconclusive}` : ''}
    </p>
    <h3>Расхождения <span>{outcomeCounts.mismatch}</span></h3>
    {feedbackCases.filter(item => item.review.outcome === 'mismatch').map(({ session: caseKey, review }) => {
      const [vehicleId, sid] = caseKey.split('/')
      const target = vehicles.find(item => item.vehicle_id === vehicleId)
      if (!target?.sessions.some(item => item.session_id === sid)) return null
      return (
        <button className="review-case" key={caseKey} disabled={busy} onClick={() => {
          resetFor(target, sid)
          setOpenJournal(true)
          setMode('mechanic')
        }}>
          <strong>{vehicleId} · {sid}</strong>
          <span>{review.reason ? reasons[review.reason] : outcomes[review.outcome]}{review.note ? ` · ${review.note}` : ''}</span>
          <ChevronRight size={17}/>
        </button>
      )
    })}
   </section>
   <section className="fleet-table"><div className="table-title"><h2>Приоритетные ТС</h2><span>Сортировка: отклонения → сбой → норма</span></div>{[...visibleFleet].sort((a,b)=>(a.latest.status==='anomaly'?0:a.latest.status==='check_failed'?1:2)-(b.latest.status==='anomaly'?0:b.latest.status==='check_failed'?1:2)||(b.latest.anomaly_score||0)-(a.latest.anomaly_score||0)).map(({vehicle:v,latest})=><button className="fleet-row" key={v.vehicle_id} disabled={busy} onClick={()=>{resetFor(v,latest.session_id);setMode('mechanic')}}><span className={`status-dot ${latest.status}`}/><div className="fleet-id"><strong>{v.vehicle_id}</strong><small>{v.garage_no} · {v.make}{v.model?` ${v.model}`:''}</small></div><span>{v.engine_model}</span><span>{latest.anomaly_title||statusText[latest.status]}</span><strong>{latest.anomaly_score===null?'—':latest.anomaly_score.toFixed(2)}</strong><ChevronRight/></button>)}</section></main>:
  <main className="workbench"><section className="control-column"><div className="vehicle-picker"><p className="eyebrow">ТРАНСПОРТНОЕ СРЕДСТВО</p><label>Госномер<select disabled={busy} value={vehicle.vehicle_id} onChange={e=>{const v=vehicles.find(x=>x.vehicle_id===e.target.value)!;resetFor(v,latestSession(v).session_id)}}>{vehicles.map(v=><option key={v.vehicle_id} value={v.vehicle_id}>{v.vehicle_id} · {v.garage_no} · {v.engine_model}</option>)}</select></label><label>Сессия<select disabled={busy} value={sessionId} onChange={e=>resetFor(vehicle,e.target.value)}>{vehicle.sessions.map(s=><option key={s.session_id} value={s.session_id}>{s.session_id} · {new Date(s.checked_at).toLocaleDateString('ru-RU')} · {statusText[s.status]}</option>)}</select></label><div className="vehicle-facts"><span><Truck size={16}/>{vehicle.make}{vehicle.model?` ${vehicle.model}`:''}</span><span><Gauge size={16}/>{vehicle.engine_model} · {vehicle.fuel}</span></div><button className="diagnose-button" onClick={diagnose} disabled={busy}><Activity size={19}/>{busy?'Выполняется…':'Получить результат диагностики'}<ArrowRight size={18}/></button></div>
   <div className="history-card"><div className="card-title"><History size={17}/><h3>Динамика проверок</h3><span>последние {history.length}</span></div><div className="chart"><svg viewBox="0 0 300 110" role="img" aria-label="График anomaly score"><path d="M10 90H290M10 50H290M10 10H290" className="grid"/><polyline points={history.map((s,i)=>`${15+i*(270/Math.max(1,history.length-1))},${95-(s.anomaly_score||0)*80}`).join(' ')} fill="none" className="trend"/>{history.map((s,i)=><circle key={s.session_id} cx={15+i*(270/Math.max(1,history.length-1))} cy={95-(s.anomaly_score||0)*80} r="5" className={s.status}/>)}</svg><div className="chart-labels">{history.map(s=><span key={s.session_id}>{s.session_id.replace('S-','S')}</span>)}</div></div><p className="history-explanation">{historyGrowth ? 'Anomaly score вырос за последний месяц: нужна внеплановая дефектовка сейчас, без переноса на следующую неделю.' : 'Динамика за последний месяц; решение принимается по фактическим проверкам и текущему отклонению.'}</p></div>
   <div className="tickets-mini"><div className="card-title"><ClipboardCheck size={17}/><h3>Заявки по ТС</h3><span>{tickets.filter(t=>t.vehicle_id===vehicle.vehicle_id).length}</span></div>{tickets.filter(t=>t.vehicle_id===vehicle.vehicle_id).slice(0,3).map(t=><div className="ticket-line" key={`${t.ticket_id}/${t.createdAt}`}><CheckCircle2 size={15}/><strong>{t.ticket_id}</strong><span>{t.session_id}</span></div>)}{!tickets.some(t=>t.vehicle_id===vehicle.vehicle_id)&&<p>Заявок пока нет</p>}</div>
  </section>
  <section className="chat-column"><div className="chat-head"><div><p className="eyebrow">ДИАГНОСТИЧЕСКИЙ ДИАЛОГ</p><h1>{vehicle.vehicle_id}<span>{vehicle.engine_model}</span></h1></div><span className="model-badge">ML: {diagnosis?.model_version||session.model_version}</span></div>{currentResult && diagnosis && (
   <section className="diagnosis-summary" aria-label="Сводка диагностики">
    <dl>
     <div><dt>Что обнаружено</dt><dd>{diagnosis.signal_quality === 'bad' ? statusText.check_failed : statusText[diagnosis.status]}{diagnosis.status === 'anomaly' && diagnosis.signal_quality !== 'bad' ? ` · ${diagnosis.anomaly_title}` : ''}</dd></div>
     <div><dt>Что сделать первым</dt><dd>{diagnosis.status === 'check_failed' || diagnosis.signal_quality === 'bad'
       ? 'Повторить запись' : diagnosis.status === 'normal' ? 'Продолжить плановый контроль'
       : currentResult.sources.length ? 'Сверить найденный фрагмент с признаками на машине' : 'Сверить фактические признаки на машине'}</dd></div>
     {currentResult.sources[0] && <div><dt>Где сверить</dt><dd><a href="#manual-source" onClick={() => {
       setSourceEvent(currentResult.id)
       setSelectedSource(0)
     }}>{currentResult.sources[0].manual}, PDF {currentResult.sources[0].pdfPage}</a></dd></div>}
    </dl>
    {diagnosis.signal_quality === 'warning' && <p className="recording-warning">На записи есть помехи. Учтите это при подтверждении.</p>}
   </section>
   )}
   {diagnosis?.recommendation&&<section className="recommendation-grid" aria-label="Технические рекомендации">
    <article><h3>Наблюдаемые признаки</h3><p>{diagnosis.recommendation.observed}</p></article>
    <article><h3>Вероятные причины</h3>{diagnosis.recommendation.possible_causes.map(text=><p key={text}>{text}</p>)}</article>
    {([['Риски',diagnosis.recommendation.risks],['Необходимые проверки',diagnosis.recommendation.checks],['Возможные ремонтные действия',diagnosis.recommendation.repairs]] as const).map(([title,items])=><article key={title}><h3>{title}</h3>{items.length?items.map(item=><p key={`${item.manual}/${item.pdf_page}/${item.text}`}>{item.text}{item.manual&&<small>{item.manual}, PDF {item.pdf_page}</small>}</p>):<p>Данных в найденных руководствах недостаточно.</p>}</article>)}
   </section>}
   <div className="messages">{messages.map(m=><div className={`message ${m.role} ${m.kind||''}`} key={m.id}>{m.role==='agent'&&<div className="agent-icon"><Wrench size={16}/></div>}<div><p>{m.text}</p>{m.kind==='anomaly'&&m.result&&<div className="metrics"><span>anomaly_score <strong>{m.result.anomaly_score?.toFixed(2)}</strong></span><span>confidence <strong>{m.result.confidence?.toFixed(2)}</strong></span><span>запись <strong>{m.result.signal_quality}</strong></span></div>}</div></div>)}</div>
   {canDraft&&<div className="action-zone"><div><ShieldCheck size={20}/><p><strong>Нужна дефектовка?</strong><span>Проверьте черновик перед отправкой. Без подтверждения запрос не уйдёт.</span></p></div><button disabled={busy} onClick={openDraft}>Подготовить заявку<ArrowRight size={17}/></button></div>}
   {diagnosis?.status === 'anomaly' && evidenceGate?.status === 'insufficient' && <p className="recording-warning" role="alert">Заявка не отправляется: {evidenceGate.reason}</p>}
   {diagnosis?.status === 'anomaly' && evidenceGate?.status === 'conflict' && <p className="recording-warning" role="alert">Заявка не отправляется из-за противоречия: {evidenceGate.reason} Показаны оба варианта для уточнения специалистом.</p>}
   {pendingClarification&&<p className="clarification-banner" role="status">CRAG: ответьте на уточнение — поиск будет повторён с новым контекстом.</p>}
   <form className="ask-form" onSubmit={ask}><textarea value={input} onChange={e=>setInput(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();ask(e)}}} placeholder="Спросите: какой момент затяжки крышек коренных подшипников?" rows={2}/><div><span>Ответы только по {vehicle.engine_model}</span><button disabled={busy||!input.trim()} aria-label="Отправить"><Send size={18}/></button></div></form><div className="quick-questions"><button onClick={()=>setInput('Почему это опасно?')}>Почему это опасно?</button><button onClick={()=>setInput('Какой момент затяжки крышек коренных подшипников?')}>Момент затяжки</button><button onClick={()=>setInput('Можно ли своим ходом перегнать машину на базу?')}>Можно перегнать?</button></div>
   <SessionJournal key={key} events={events} initiallyOpen={openJournal}/>
   {currentResult && diagnosis?.status !== 'check_failed' && diagnosis?.signal_quality !== 'bad' && (
    <FeedbackForm key={`${key}/${currentResult.id}`} previous={feedback} disabled={busy} onSave={saveFeedback}/>
   )}
  </section>
  <aside className="source-column" id="manual-source"><div className="source-head"><div><p className="eyebrow">ДОКАЗАТЕЛЬНАЯ БАЗА</p><h2>Руководство</h2></div><BookOpen size={21}/></div>{!activeSource?<div className="empty-source"><FileText size={31}/><h3>Источник появится здесь</h3><p>Поиск ограничен документами для двигателя выбранной машины.</p></div>:<><div className="source-tabs">{sources.map((s,i)=><button className={selectedSource===i?'active':''} key={s.id} onClick={()=>setSelectedSource(i)}>PDF {s.pdfPage}</button>)}</div><article className="source-document"><span className="source-tag">PDF-СТРАНИЦА {activeSource.pdfPage}</span><h3>{activeSource.manual}</h3><p className="source-engine">{vehicle.engine_model} · издание {activeSource.year}</p><blockquote>{activeSource.text}</blockquote><div className="verified"><CheckCircle2 size={15}/>Фрагмент из локального индекса</div></article></>}<div className="trace"><h3>Вызовы инструментов</h3>{trace.length ? trace.map(item => <p key={String(item)}>{item}</p>) : <span>Вызовов пока нет</span>}</div></aside>
  </main>}
  {draftOpen&&diagnosis&&currentResult&&<div className="modal-bg" onMouseDown={e=>{if(e.target===e.currentTarget)setDraftOpen(false)}}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="draft-title"><button className="modal-close" onClick={()=>setDraftOpen(false)} aria-label="Закрыть"><X/></button><p className="eyebrow">ПОДТВЕРЖДЕНИЕ ДЕЙСТВИЯ</p><h2 id="draft-title">Заявка на дефектовку</h2><p className="modal-sub">Проверьте конкретную версию черновика. После подтверждения она будет отправлена в Mock ТОиР.</p><div className="draft-facts"><span>ТС<strong>{vehicle.vehicle_id}</strong></span><span>Сессия<strong>{diagnosis.session_id}</strong></span><span>Тип<strong>{diagnosis.anomaly_type}</strong></span></div><label>Заключение<textarea value={conclusion} onChange={e=>setConclusion(e.target.value)} rows={4}/></label><label>Приоритет<select value={urgency} onChange={e=>setUrgency(e.target.value)}><option value="low">low — плановая проверка</option><option value="medium">medium — требуется внимание</option><option value="high">high — высокий приоритет</option></select></label><div className="draft-refs"><strong>Работы и источники</strong>{currentResult.sources.slice(0,2).map(s=><p key={s.id}>Проверка · {s.manual} · PDF {s.pdfPage}</p>)}<span>Запчасти: не определены — будут назначены после дефектовки.</span></div><button className="confirm-button" disabled={busy||!conclusion.trim()} onClick={createTicket}><Check size={18}/>{busy?'Отправка…':'Подтвердить и создать заявку'}</button></div></div>}
  {notice&&<div className="notice"><CheckCircle2 size={18}/>{notice}</div>}
 </div>
}
