import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Activity, ArrowRight, Check, CheckCircle2, ChevronDown, CircleGauge, ClipboardCheck, FileText, Gauge, History, Menu, MessageSquareText, Send, ShieldCheck, Truck, Wrench, X } from 'lucide-react'
import { FeedbackForm, SessionJournal } from './components/SessionJournal'
import { diagnosticPolicy, latestSession, mlTool, ragTool, toirTool, vehicles, type Session, type Vehicle } from './lib/engine'
import { validateEvidenceSet } from './lib/graph'
import { FleetView } from './components/FleetView'
import { addEntry, journalStorageKey, latestFeedback, loadJournal, sessionKey, type FeedbackInput, type JournalEntry, type TicketPayload } from './lib/journal'
import './App.css'
import './redesign.css'
import './fresh-design.css'
import './target-design.css'

type Mode = 'mechanic' | 'fleet'
type Msg = { id: string; role: 'agent' | 'user'; text: string; kind?: 'normal' | 'anomaly' | 'failed'; result?: Session }
type Ticket = { ticket_id: string; vehicle_id: string; session_id: string; createdAt: string }
const initialVehicle = vehicles.find(v => v.vehicle_id === 'E549YT198') || vehicles[0]
const initialSession = initialVehicle.sessions.find(s => s.session_id === 'S-0011') || latestSession(initialVehicle)
const statusText = { normal: 'Норма', anomaly: 'Отклонение', check_failed: 'Сбой записи' }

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
  const [handoverOpen, setHandoverOpen] = useState(false)
  const [mobileSourceOpen, setMobileSourceOpen] = useState(false)
  const [vehiclePickerOpen, setVehiclePickerOpen] = useState(false)
  const [vehicleQuery, setVehicleQuery] = useState('')
  const [controlsOpen, setControlsOpen] = useState(false)

  useEffect(() => { window.scrollTo(0, 0) }, [mode])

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
  const messages = chatMessages(events, vehicle, sessionId)
  const session = vehicle.sessions.find(s => s.session_id === sessionId) || latestSession(vehicle)
  const history = vehicle.sessions.filter(s => { const elapsed = new Date(session.checked_at).getTime() - new Date(s.checked_at).getTime(); return elapsed >= 0 && elapsed <= 31*86400000 })
  const historyGrowth = history.length > 1 && history.at(-1)!.anomaly_score !== null && history[0].anomaly_score !== null && history.at(-1)!.anomaly_score! > history[0].anomaly_score!
  const tickets = [
    ...Object.entries(journal).flatMap(([session, entries]) => entries.flatMap(event =>
      event.kind === 'ticket' && event.ticketId
        ? [{ ticket_id: event.ticketId, vehicle_id: session.split('/')[0], session_id: session.split('/')[1], createdAt: event.at }]
        : [],
    )),
    ...legacyTickets,
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const previousMatches = diagnosis?.anomaly_type ? vehicle.sessions.filter(item => item.session_id !== sessionId && new Date(item.checked_at).getTime() < new Date(session.checked_at).getTime() && item.anomaly_type === diagnosis.anomaly_type) : []
  const previousTickets = tickets.filter(ticket => ticket.vehicle_id === vehicle.vehicle_id && ticket.session_id !== sessionId)
  const requiredFacets = diagnosis?.anomaly_type === 'F02' ? ['value', 'procedure'] as const : ['procedure'] as const
  const evidenceGate = diagnosis?.evidence_gate || (currentResult ? validateEvidenceSet(currentResult.sources, [...requiredFacets], diagnosis?.anomaly_title || '') : undefined)
  const supportedChecks = (diagnosis?.recommendation?.checks || []).filter(item => item.text && currentResult?.sources.some(source => source.manual === item.manual && source.pdfPage === item.pdf_page && source.text.includes(item.text)))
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
        message = `Низкая уверенность результата: ${result.confidence?.toFixed(2)} ниже порога 0,50. Повторите проверку; заявка по этой записи не создаётся.`
      } else {
        message = `Предполагаемое отклонение: ${result.anomaly_title}. ${result.description} Уверенность результата: ${result.confidence === null ? "не указана" : `${Math.round(result.confidence * 100)}%`}. Для подтверждения нужна проверка на машине.`
      }
      const found = result.status === 'anomaly' && result.signal_quality !== 'bad' && policy === 'okay'
        ? result.evidence_gate?.status === 'insufficient' ? [] : result.sources ?? []
        : []
      record({ kind: 'diagnosis', result, message, sources: found })
    } catch {
      record({ kind: 'diagnosisError', message: `Не удалось получить результат. Проверьте подключение и попробуйте ещё раз.` })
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
      if (!pendingClarification) try {
        const contextualQuestion = question
        const history = events.slice(-8).flatMap(event => event.kind === 'question'
          ? [{ role: 'user', content: event.question }, { role: 'assistant', content: event.answer }]
          : event.kind === 'diagnosis' ? [{ role: 'assistant', content: event.message }] : [])
        const autonomous = await ragTool.agentAsk(contextualQuestion, vehicle.vehicle_id, sessionId, vehicle.engine_model, history, vehicle.sessions.filter(item => item.session_id !== sessionId && new Date(item.checked_at).getTime() < new Date(session.checked_at).getTime()).slice(-5).map(item => ({session_id:item.session_id,checked_at:item.checked_at,status:item.status,anomaly_title:item.anomaly_title})), previousTickets.slice(0, 5).map(item => ({ticket_id:item.ticket_id,session_id:item.session_id})))
        const answer = autonomous.gate.status === 'sufficient' || autonomous.gate.status === 'conflict' ? autonomous.answer
          : autonomous.needs_clarification ? `Оснований недостаточно. ${autonomous.follow_up}` : `Данных недостаточно: ${autonomous.gate.reason}`
        setPendingClarification(autonomous.needs_clarification ? { question } : null)
        record({ kind: 'question', question, answer, sources: autonomous.sources })
        if (autonomous.action === 'prepare_ticket') {
          if (canDraft) openDraft()
          else notify('Сначала получите результат диагностики с подходящими источниками')
        }
        setSourceEvent(null)
        setSelectedSource(0)
        return
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('503')) throw error
      }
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
    } catch {
      record({ kind: 'question', question, answer: `Не удалось найти ответ. Проверьте подключение и попробуйте ещё раз.`, sources: [] })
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
    setUrgency('medium')
    setConclusion(`${diagnosis.anomaly_title}: ${diagnosis.description}. Требуется подтверждение на дефектовке.`)
    setDraftOpen(true)
  }

  async function createTicket() {
    if (requestInProgress.current || !canDraft || !diagnosis?.anomaly_type || !currentResult || !conclusion.trim()) return
    const linkedSources = supportedChecks.length ? currentResult.sources.filter(source => supportedChecks.some(item => item.manual === source.manual && item.pdf_page === source.pdfPage)) : currentResult.sources.slice(0, 1)
    if (!linkedSources.length) {
      notify('Не найдены подтверждённые источниками работы для заявки')
      return
    }
    const payload: TicketPayload = {
      vehicle_id: vehicle.vehicle_id,
      session_id: sessionId,
      anomaly_type: diagnosis.anomaly_type,
      conclusion: conclusion.trim(),
      urgency,
      operations: supportedChecks.length ? supportedChecks.map(item => item.text) : [`Провести дефектовку узла: ${diagnosis.anomaly_title}. Конкретные проверки определить по руководству.`],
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
  <header className="topbar"><button className="logo" onClick={()=>setMode('mechanic')}><span><Wrench size={21}/></span><span className="logo-copy">НейроДВС<small>Цифровой механик</small></span></button><nav className={navOpen?'open':''}><button className={mode==='mechanic'?'active':''} onClick={()=>{setMode('mechanic');setNavOpen(false)}}><MessageSquareText size={17}/>Пост диагностики</button><button className={mode==='fleet'?'active':''} onClick={()=>{setMode('fleet');setNavOpen(false)}}><CircleGauge size={17}/>Главный механик</button></nav><div className="system-status"><i/>Демонстрационный режим</div><button className="menu" onClick={()=>setNavOpen(!navOpen)} aria-label="Меню">{navOpen?<X/>:<Menu/>}</button></header>
  {mode==='fleet'?<FleetView vehicles={vehicles} journal={journal} onOpen={(target,sid)=>{resetFor(target,sid);setMode('mechanic')}}/>:
  <main className="workbench"><section className={`control-column ${controlsOpen ? 'controls-open' : ''}`}><div className="vehicle-picker"><button className="controls-close" onClick={()=>setControlsOpen(false)} aria-label="Закрыть выбор машины"><X size={19}/></button><p className="eyebrow">ТРАНСПОРТНОЕ СРЕДСТВО</p><label className="native-select-hidden">Госномер<select disabled={busy} value={vehicle.vehicle_id} onChange={e=>{const v=vehicles.find(x=>x.vehicle_id===e.target.value)!;resetFor(v,latestSession(v).session_id)}}>{vehicles.map(v=><option key={v.vehicle_id} value={v.vehicle_id}>{v.vehicle_id} · {v.garage_no} · {v.engine_model}</option>)}</select></label><button type="button" className="vehicle-select-button" disabled={busy} onClick={()=>{setVehicleQuery('');setVehiclePickerOpen(true)}}><span><small>Госномер</small><strong>{vehicle.vehicle_id}</strong><span>{vehicle.garage_no} · {vehicle.engine_model}</span></span><ChevronDown size={18}/></button><label>Сессия<select disabled={busy} value={sessionId} onChange={e=>resetFor(vehicle,e.target.value)}>{vehicle.sessions.map(s=><option key={s.session_id} value={s.session_id}>{s.session_id} · {new Date(s.checked_at).toLocaleDateString('ru-RU')} · {statusText[s.status]}</option>)}</select></label><div className="vehicle-facts"><span><Truck size={16}/>{vehicle.make}{vehicle.model?` ${vehicle.model}`:''}</span><span><Gauge size={16}/>{vehicle.engine_model} · {vehicle.fuel}</span></div><button className="diagnose-button" onClick={diagnose} disabled={busy}><Activity size={19}/>{busy?'Выполняется…':'Получить результат диагностики'}<ArrowRight size={18}/></button></div>
   <div className="history-card"><div className="card-title"><History size={17}/><h3>Динамика проверок</h3><span>последние {history.length}</span></div><div className="chart"><svg viewBox="0 0 300 110" role="img" aria-label="График показателя отклонения"><path d="M10 90H290M10 50H290M10 10H290" className="grid"/>{history.slice(1).map((s,i)=>s.anomaly_score!==null && history[i].anomaly_score!==null ? <line key={s.session_id} x1={15+i*(270/Math.max(1,history.length-1))} y1={95-history[i].anomaly_score!*80} x2={15+(i+1)*(270/Math.max(1,history.length-1))} y2={95-s.anomaly_score*80} className="trend"/> : null)}{history.map((s,i)=>s.anomaly_score===null ? <text key={s.session_id} x={15+i*(270/Math.max(1,history.length-1))} y="97" textAnchor="middle" fill="#a84643">×</text> : <circle key={s.session_id} cx={15+i*(270/Math.max(1,history.length-1))} cy={95-s.anomaly_score*80} r="5" className={s.status}/>)}</svg><div className="chart-labels">{history.map(s=><span key={s.session_id}>{s.session_id.replace('S-','S')}</span>)}</div></div><p className="history-explanation">{historyGrowth ? 'Показатель отклонения вырос за последний месяц. Это повод разобрать проверку, а не автоматическое решение о срочном ремонте.' : 'Динамика за последний месяц; решение принимается по фактическим проверкам и текущему отклонению.'}</p></div>
   <div className="tickets-mini"><div className="card-title"><ClipboardCheck size={17}/><h3>Заявки по ТС</h3><span>{tickets.filter(t=>t.vehicle_id===vehicle.vehicle_id).length}</span></div>{tickets.filter(t=>t.vehicle_id===vehicle.vehicle_id).slice(0,3).map(t=><div className="ticket-line" key={`${t.ticket_id}/${t.createdAt}`}><CheckCircle2 size={15}/><strong>{t.ticket_id}</strong><span>{t.session_id}</span></div>)}{!tickets.some(t=>t.vehicle_id===vehicle.vehicle_id)&&<p>Заявок пока нет</p>}</div>
  </section>
  <section className="chat-column"><div className="fresh-intro"><p>ПОСТ ДИАГНОСТИКИ</p><h2>Проверка двигателя<span>.</span></h2><small>Результат записи и рекомендации для работы</small></div><button className="mobile-vehicle" onClick={()=>setControlsOpen(!controlsOpen)} aria-expanded={controlsOpen}><span className="mobile-vehicle-icon"><Truck size={19}/></span><span className="mobile-vehicle-info"><small>Выбранная машина</small><strong>{vehicle.vehicle_id}</strong><span>{vehicle.engine_model} · {sessionId}</span></span><span className="mobile-vehicle-change">Изменить <ChevronDown size={16}/></span></button><div className="chat-head"><div><p className="eyebrow">ДИАГНОСТИЧЕСКИЙ ДИАЛОГ</p><h1>{vehicle.vehicle_id}<span>{vehicle.engine_model}</span></h1></div><span className="model-badge">Версия системы: {diagnosis?.model_version||session.model_version}</span></div>   <div className="messages">{messages.map(m=>{const event=m.role==='agent'?viewable.find(item=>`${item.id}-agent`===m.id):undefined;return <div className={`message ${m.role} ${m.kind||''}`} key={m.id}>{m.role==='agent'&&<div className="agent-icon"><Wrench size={16}/></div>}<div className="message-content">{m.role==='agent'&&<div className="message-author">Цифровой механик</div>}<p>{m.text}</p>{m.kind==='anomaly'&&m.result&&<div className="metrics"><span>Предположение системы, не подтверждённый дефект</span><span>Качество записи: {m.result.signal_quality==='good'?'хорошее':m.result.signal_quality==='warning'?'есть помехи':'непригодна'}</span></div>}{event&&event.sources.length>0&&<details className="message-sources"><summary><FileText size={16}/> Источники · {event.sources.length}</summary>{event.sources.map((source,index)=><button key={source.id} onClick={()=>{setSourceEvent(event.id);setSelectedSource(index);setMobileSourceOpen(true)}}><span className="citation-number">{index+1}</span><span>{source.manual}<small>Страница PDF {source.pdfPage}</small></span><ChevronDown size={15}/></button>)}</details>}</div></div>})}</div>
   {currentResult && diagnosis && (
   <section className="diagnosis-summary" aria-label="Сводка диагностики">
    <dl>
     <div><dt>Что обнаружено</dt><dd>{diagnosis.signal_quality === 'bad' ? statusText.check_failed : statusText[diagnosis.status]}{diagnosis.status === 'anomaly' && diagnosis.signal_quality !== 'bad' ? ` · ${diagnosis.anomaly_title}` : ''}</dd></div>
     <div><dt>Что сделать первым</dt><dd>{diagnosis.status === 'check_failed' || diagnosis.signal_quality === 'bad'
       ? 'Повторить запись' : diagnosis.status === 'normal' ? 'Продолжить плановый контроль'
       : currentResult.sources.length ? 'Проверить признаки на машине и применимость руководства' : 'Сверить фактические признаки на машине'}</dd></div>
     {currentResult.sources[0] && <div><dt>Найденный источник</dt><dd><a href="#manual-source" onClick={() => {
       setSourceEvent(currentResult.id)
       setSelectedSource(0)
       setMobileSourceOpen(true)
     }}>{currentResult.sources[0].manual}, PDF {currentResult.sources[0].pdfPage}</a></dd></div>}
    </dl>
    {diagnosis.signal_quality === 'warning' && <p className="recording-warning">На записи есть помехи. Учтите это при подтверждении.</p>}
   </section>
   )}
   {diagnosis && (previousMatches.length > 0 || previousTickets.length > 0) && <aside className="vehicle-history-note" aria-label="История этой машины"><strong>Ранее по этой машине</strong>{previousMatches.length > 0 && <p>Такой же тип отклонения был в {previousMatches.length} предыдущих проверках: {previousMatches.map(item => new Date(item.checked_at).toLocaleDateString('ru-RU')).join(', ')}. Это отдельные записи; причина могла отличаться.</p>}{previousTickets.length > 0 && <p>В этом браузере сохранено предыдущих заявок: {previousTickets.length}.</p>}</aside>}
   {diagnosis?.recommendation&&<details className="recommendation-details" open><summary>Рекомендации и основания</summary><section className="recommendation-grid" aria-label="Технические рекомендации">
    <article><h3>Наблюдаемые признаки</h3><p>{diagnosis.recommendation.observed}</p></article>
    {([['Возможные причины',diagnosis.recommendation.causes || []],['Риски',diagnosis.recommendation.risks],['Необходимые проверки',diagnosis.recommendation.checks],['Возможные ремонтные действия',diagnosis.recommendation.repairs]] as const).map(([title,items])=><article key={title}><h3>{title}</h3>{items.length?items.map(item=><p key={`${item.manual}/${item.pdf_page}/${item.text}`}>{item.text}{item.manual&&<button className="source-inline" onClick={()=>{setSourceEvent(currentResult!.id);setSelectedSource(Math.max(0,currentResult!.sources.findIndex(source=>source.manual===item.manual&&source.pdfPage===item.pdf_page)));setMobileSourceOpen(true)}}>{item.manual}, PDF {item.pdf_page}</button>}</p>):<p>Данных в найденных руководствах недостаточно.</p>}</article>)}
   </section></details>}

   {!diagnosticEvent&&!controlsOpen&&<button className="start-diagnosis" onClick={diagnose} disabled={busy}><Activity size={18}/>{busy?'Получаем результат…':'Получить результат диагностики'}<ArrowRight size={17}/></button>}
   {canDraft&&<div className="action-zone"><div><ShieldCheck size={20}/><p><strong>Нужна дефектовка?</strong><span>Проверьте черновик перед отправкой. Без подтверждения запрос не уйдёт.</span></p></div><button disabled={busy} onClick={openDraft}>Подготовить заявку<ArrowRight size={17}/></button></div>}
   {diagnosis?.status === 'anomaly' && evidenceGate?.status === 'insufficient' && <p className="recording-warning" role="alert">В руководствах недостаточно оснований для рекомендаций: {evidenceGate.reason}. Проверьте машину и уточните данные для дефектовки.</p>}
   {diagnosis?.status === 'anomaly' && evidenceGate?.status === 'conflict' && <p className="recording-warning" role="alert">Заявка не отправляется из-за противоречия: {evidenceGate.reason} Показаны оба варианта для уточнения специалистом.</p>}
   {pendingClarification&&<p className="clarification-banner" role="status">Ответьте на уточнение, чтобы продолжить поиск по руководству.</p>}
   <form className="ask-form" onSubmit={ask}><textarea value={input} onChange={e=>setInput(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();ask(e)}}} placeholder="Спросите: какой момент затяжки крышек коренных подшипников?" rows={2}/><div><span>Ответы только по {vehicle.engine_model}</span><button disabled={busy||!input.trim()} aria-label="Отправить"><Send size={18}/></button></div></form><div className="quick-questions"><button onClick={()=>setInput('Почему это опасно?')}>Почему это опасно?</button><button onClick={()=>setInput('Какой момент затяжки крышек коренных подшипников?')}>Момент затяжки</button><button onClick={()=>setInput('Можно ли своим ходом перегнать машину на базу?')}>Можно перегнать?</button></div>
   <SessionJournal key={key} events={events} initiallyOpen={openJournal}/>
   {currentResult && diagnosis?.status !== 'check_failed' && diagnosis?.signal_quality !== 'bad' && (
    <FeedbackForm key={`${key}/${currentResult.id}`} previous={feedback} disabled={busy} onSave={saveFeedback}/>
   )}
   {diagnosis&&<div className="case-utilities"><button className="button" onClick={()=>setHandoverOpen(true)}>Передать смене</button><details className="similar-cases"><summary><span>Похожие случаи</span><ChevronDown size={18}/></summary>{vehicles.filter(item=>item.vehicle_id!==vehicle.vehicle_id&&item.engine_model===vehicle.engine_model&&item.sessions.some(s=>s.anomaly_type===diagnosis.anomaly_type)).slice(0,3).map(item=><button key={item.vehicle_id} onClick={()=>resetFor(item,item.sessions.find(s=>s.anomaly_type===diagnosis.anomaly_type)!.session_id)}>{item.vehicle_id} · тот же тип сигнала<span>Причина может отличаться</span></button>)}</details></div>}
  </section>
  {mobileSourceOpen&&<button className="source-scrim" aria-label="Закрыть источник" onClick={()=>setMobileSourceOpen(false)}/>}
  <aside className={`source-column ${mobileSourceOpen?'mobile-open':''}`} id="manual-source"><div className="source-head"><div><p className="source-kicker">Источник ответа</p><h2>Руководство</h2></div><button className="source-close" aria-label="Закрыть документ" onClick={()=>setMobileSourceOpen(false)}><X size={19}/></button></div>{!activeSource?<div className="empty-source"><FileText size={31}/><h3>Источник появится здесь</h3><p>Поиск ограничен документами для двигателя выбранной машины.</p></div>:<><div className="source-tabs">{sources.map((s,i)=><button className={selectedSource===i?'active':''} key={s.id} onClick={()=>setSelectedSource(i)}>PDF {s.pdfPage}</button>)}</div><article className="source-document"><span className="source-tag">PDF-СТРАНИЦА {activeSource.pdfPage}</span><h3>{activeSource.manual}</h3><p className="source-engine">{vehicle.engine_model} · издание {activeSource.year}</p><blockquote>{activeSource.text}</blockquote><div className="verified"><FileText size={15}/>Фрагмент из руководства</div></article></>}</aside>
  </main>}
  {vehiclePickerOpen&&<div className="modal-bg" onMouseDown={e=>{if(e.target===e.currentTarget)setVehiclePickerOpen(false)}}><div className="modal vehicle-picker-sheet" role="dialog" aria-modal="true" aria-labelledby="vehicle-picker-title"><button className="modal-close" aria-label="Закрыть" onClick={()=>setVehiclePickerOpen(false)}><X/></button><h2 id="vehicle-picker-title">Выбор машины</h2><label className="fleet-search"><span className="sr-only">Поиск машины</span><input autoFocus type="search" placeholder="Госномер, модель или двигатель" value={vehicleQuery} onChange={e=>setVehicleQuery(e.target.value)}/></label><div className="vehicle-options">{vehicles.filter(item=>`${item.vehicle_id} ${item.garage_no} ${item.make} ${item.model||''} ${item.engine_model}`.toLowerCase().includes(vehicleQuery.toLowerCase())).map(item=><button key={item.vehicle_id} className={item.vehicle_id===vehicle.vehicle_id?'selected':''} onClick={()=>{resetFor(item,latestSession(item).session_id);setVehiclePickerOpen(false)}}><strong>{item.vehicle_id}</strong><span>{item.make} {item.model}</span><small>{item.garage_no} · {item.engine_model}</small></button>)}</div></div></div>}
  {draftOpen&&diagnosis&&currentResult&&<div className="modal-bg" onMouseDown={e=>{if(e.target===e.currentTarget)setDraftOpen(false)}}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="draft-title"><button className="modal-close" onClick={()=>setDraftOpen(false)} aria-label="Закрыть"><X/></button><p className="eyebrow">ПОДТВЕРЖДЕНИЕ ДЕЙСТВИЯ</p><h2 id="draft-title">Заявка на дефектовку</h2><p className="modal-sub">Проверьте конкретную версию черновика. После подтверждения она будет отправлена в Mock ТОиР.</p><div className="draft-facts"><span>ТС<strong>{vehicle.vehicle_id}</strong></span><span>Сессия<strong>{diagnosis.session_id}</strong></span><span>Тип<strong>{diagnosis.anomaly_type}</strong></span></div><label>Заключение<textarea value={conclusion} onChange={e=>setConclusion(e.target.value)} rows={4}/></label><label>Приоритет <span>Оцените по фактическому состоянию машины</span><select value={urgency} onChange={e=>setUrgency(e.target.value)}><option value="low">low — плановая проверка</option><option value="medium">medium — требуется внимание</option><option value="high">high — высокий приоритет</option></select></label><div className="draft-refs"><strong>Работы и источники</strong>{supportedChecks.length ? supportedChecks.map((item, index)=><p key={`${item.manual}/${item.pdf_page}/${index}`}>{item.text} · {item.manual}, PDF {item.pdf_page}</p>) : <p>Провести дефектовку узла: {diagnosis.anomaly_title}. Конкретные проверки определить по руководству. Источник для ознакомления: {currentResult.sources[0]?.manual}, PDF {currentResult.sources[0]?.pdfPage}.</p>}<span>Запчасти: не определены — будут назначены после дефектовки.</span></div><button className="confirm-button" disabled={busy||!conclusion.trim()} onClick={createTicket}><Check size={18}/>{busy?'Отправка…':'Подтвердить и создать заявку'}</button></div></div>}
  {handoverOpen&&diagnosis&&<div className="modal-bg" onMouseDown={e=>{if(e.target===e.currentTarget)setHandoverOpen(false)}}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="handover-title"><button className="modal-close" aria-label="Закрыть" onClick={()=>setHandoverOpen(false)}><X/></button><h2 id="handover-title">Передача смене</h2><p className="modal-sub">Сводка формируется из выбранной проверки. Предположение не отмечено как подтверждённый дефект.</p><textarea className="handover-text" readOnly rows={8} value={`${vehicle.vehicle_id} · ${vehicle.engine_model}\nПроверка ${sessionId}: ${diagnosis.anomaly_title||statusText[diagnosis.status]}\nПризнаки: ${diagnosis.description}\nИтог на машине: ${feedback?feedback.outcome:'не отмечен'}\nИсточники: ${currentResult?.sources.slice(0,3).map(s=>`${s.manual}, PDF ${s.pdfPage}`).join('; ')||'нет'}`}/><button className="confirm-button" onClick={async()=>{try{await navigator.clipboard.writeText(document.querySelector<HTMLTextAreaElement>('.handover-text')!.value);notify('Сводка для смены скопирована')}catch{notify('Выделите текст и скопируйте вручную')}}}>Скопировать сводку</button></div></div>}
  <nav className="fresh-mobile-nav" aria-label="Основная навигация"><button className={mode==='mechanic'?'active':''} onClick={()=>setMode('mechanic')}><MessageSquareText size={19}/>Диагностика</button><button className={mode==='fleet'?'active':''} onClick={()=>setMode('fleet')}><CircleGauge size={19}/>Парк</button></nav>
  {notice&&<div className="notice"><CheckCircle2 size={18}/>{notice}</div>}
 </div>
}
