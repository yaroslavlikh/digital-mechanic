import fleetData from '../data/vehicles.json'
import knowledgeData from '../data/knowledge.json'
import { buildGraph, expandEvidence, type EvidenceChunk } from './graph'

export type RecommendationItem={text:string;manual:string;pdf_page:number|null}
export type Recommendation={observed:string;possible_causes:string[];causes?:RecommendationItem[];risks:RecommendationItem[];checks:RecommendationItem[];repairs:RecommendationItem[];sources:{manual:string;pdf_page:number}[]}
export type Session = { session_id: string; checked_at: string; status: 'normal'|'anomaly'|'check_failed'; anomaly_type: string|null; anomaly_title: string|null; anomaly_score: number|null; confidence: number|null; signal_quality: 'good'|'warning'|'bad'; description: string; model_version: string; sources?:EvidenceChunk[]; evidence_gate?:{status:string;reason:string}; recommendation?:Recommendation }
export type Vehicle = { vehicle_id: string; garage_no: string; make: string; model: string|null; vehicle_type: string; engine_model: string; fuel: string; sessions: Session[] }
export type Chunk = { id: string; documentId: string; manual: string; engines: string[]; year: number; pdfPage: number; text: string }
export type RankedChunk = Chunk & { score: number }
export const vehicles = fleetData.vehicles as Vehicle[]
export const chunks = knowledgeData.chunks as Chunk[]
export const manuals = knowledgeData.manuals

const STOP = new Set('и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между'.split(' '))
const SYNONYMS: Record<string,string[]> = { коленвал:['коленчатый','вал'], затяжки:['момент','тяга'], давление:['масла','масло'], опасно:['запрещается','запрещено','эксплуатация'], своим:['эксплуатация','движение'], перегнать:['эксплуатация','движение'], стук:['шум','стуки'], дымит:['дымный','выхлоп'], топливо:['топливная','топливоподача'], проверить:['проверка','проверьте'], ремонт:['ремонт','замена'], давления:['давление'] }
function stem(w:string){return w.replace(/(иями|ями|ами|иях|ов|ев|ом|ем|ам|ям|ах|ях|ыми|ими|ого|его|ому|ему|ными|ным|ной|ная|ное|ные|ный|ным|ных|ном|ает|яет|ют|ут|ит|ят|ала|или|ать|ять|еть|ость|ости|а|я|ы|и|у|ю|е|й|о|ь)$/u,'')}
export function tokenize(text:string){const words=text.toLowerCase().replaceAll('ё','е').match(/[a-zа-я0-9]+/giu)||[];return [...new Set(words.filter(w=>w.length>1&&!STOP.has(w)).map(stem).flatMap(w=>[w,...(SYNONYMS[w]||[]).map(stem)]))]}
const tokenCache=new Map(chunks.map(c=>[c.id,tokenize(c.text)]))
const df=new Map<string,number>();for(const c of chunks)for(const t of new Set(tokenCache.get(c.id)))df.set(t,(df.get(t)||0)+1)

function charNgrams(text:string){
 const normalized=` ${text.toLowerCase().replaceAll('ё','е').replace(/[^a-zа-я0-9]+/giu,' ')} `
 const grams=new Map<string,number>()
 for(let i=0;i<normalized.length-3;i++){const gram=normalized.slice(i,i+4);grams.set(gram,(grams.get(gram)||0)+1)}
 return grams
}
const charCache=new Map(chunks.map(c=>[c.id,charNgrams(c.text)]))
function cosine(a:Map<string,number>,b:Map<string,number>){
 let dot=0,normA=0,normB=0
 for(const value of a.values())normA+=value*value
 for(const value of b.values())normB+=value*value
 for(const [gram,value] of a)dot+=value*(b.get(gram)||0)
 return normA&&normB?dot/Math.sqrt(normA*normB):0
}

export function searchManuals(query:string, engineModel:string, limit=4):RankedChunk[]{
 const q=tokenize(query);if(!q.length)return[]
 const eligible=chunks.filter(c=>c.engines.includes(engineModel))
 const lexical=eligible.map(c=>{
  const tokens=tokenCache.get(c.id)||[];const counts=new Map<string,number>();tokens.forEach(t=>counts.set(t,(counts.get(t)||0)+1));let score=0;let matched=0
  for(const t of q){const tf=counts.get(t)||0;if(tf){matched++;score+=Math.log(1+(chunks.length-(df.get(t)||1)+.5)/((df.get(t)||1)+.5))*(tf*2.2)/(tf+1.2)}}
  const coverage=matched/q.length;score*=.3+.7*coverage
  if(/момент|затяж/.test(query.toLowerCase())&&/момент|затяж/.test(c.text.toLowerCase()))score*=1.6
  return {...c,score}
 }).filter(c=>c.score>0).sort((a,b)=>b.score-a.score)
 const queryGrams=charNgrams(query)
 const character=new Map(eligible.map(c=>[c.id,cosine(queryGrams,charCache.get(c.id)||new Map())]))
 return lexical.map(c=>({...c,score:c.score+.35*(character.get(c.id)||0)})).sort((a,b)=>b.score-a.score).slice(0,limit)
}

const graphCache=new Map<string,ReturnType<typeof buildGraph>>()
export function searchEvidenceGraph(query:string,engineModel:string):EvidenceChunk[]{
 const eligible=chunks.filter(c=>c.engines.includes(engineModel))
 if(!graphCache.has(engineModel))graphCache.set(engineModel,buildGraph(eligible))
 const primary=searchManuals(query,engineModel,4)
 return expandEvidence(primary,eligible,graphCache.get(engineModel)!,1,6)
}

export type DiagnosticPolicy='okay'|'incompatible'|'low_confidence'
export function diagnosticPolicy(result:Session,vehicle:Vehicle):DiagnosticPolicy{
 if(result.status==='anomaly'&&vehicle.fuel.toLowerCase().includes('бензин')&&result.anomaly_type==='F08')return 'incompatible'
 if(result.status==='anomaly'&&(result.confidence===null||result.confidence<0.5))return 'low_confidence'
 return 'okay'
}

const GENERIC_QUERY=new Set(['можно','нужно','нужен','разрешено','разреш','следует','стоит','будет','делать','сказать','хочу','ремонт','проверк','работ','двигател','норм','допуск','правил','услов','порядок','расскаж','объясн'])
export function unsupportedQueryTerms(query:string){
 const words=query.toLowerCase().replaceAll('ё','е').match(/[a-zа-я0-9]+/giu)||[]
 return [...new Set(words.filter(w=>w.length>3&&!STOP.has(w)&&!GENERIC_QUERY.has(w)).map(stem).filter(w=>!df.has(w)&&!(SYNONYMS[w]||[]).some(s=>df.has(stem(s)))))]
}

export function queryMatchesEvidence(query:string,fragment:string){
 const words=query.toLowerCase().replaceAll('ё','е').match(/[a-zа-я0-9]+/giu)||[]
 const subjects=[...new Set(words.filter(w=>w.length>3&&!STOP.has(w)&&!GENERIC_QUERY.has(w)).map(stem))]
 if(!subjects.length)return true
 const evidence=new Set(fragment.toLowerCase().replaceAll('ё','е').match(/[a-zа-я0-9]+/giu)?.map(stem)||[])
 const covered=subjects.filter(term=>evidence.has(term)).length
 return covered/subjects.length>=.75
}

const agentBase=()=>import.meta.env.VITE_AGENT_URL||''
async function agentPost<T>(path:string,body:Record<string,unknown>):Promise<T>{const base=agentBase();const url=base?`${base}${path}`:`/agent${path}`;const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw new Error(`Agent API: ${r.status}`);return await r.json() as T}
export const mlTool={name:'Результат диагностики',diagnose:(vehicle_id:string,session_id:string)=>agentPost<Session>('/diagnose',{vehicle_id,session_id})}
export const ragTool={name:'Поиск по руководствам',search:(question:string,engine_model:string,clarification='')=>agentPost<{answer:string;sources:EvidenceChunk[];gate:{status:string;reason:string};needs_clarification:boolean;follow_up:string|null;crag_retried:boolean}>('/ask',{question,engine_model,clarification}),agentAsk:(message:string,vehicle_id:string,session_id:string,engine_model:string,history:{role:string;content:string}[],vehicle_history:Partial<Session>[],vehicle_tickets:{ticket_id:string;session_id:string}[])=>agentPost<{answer:string;sources:EvidenceChunk[];gate:{status:string;reason:string};needs_clarification:boolean;follow_up:string|null;tool_calls:{name:string;args:Record<string,unknown>}[];mode:string;action?:'prepare_ticket'}>('/chat',{message,vehicle_id,session_id,engine_model,history,vehicle_history,vehicle_tickets})}
export const toirTool={name:'Создание заявки',create:(payload:Record<string,unknown>)=>agentPost<{ticket_id:string;status:string}>('/tickets',{...payload,confirmed:true})}

export function planTool(input:string){const q=input.toLowerCase();const scores={diagnose:(q.match(/диагност|проверк|результат/g)||[]).length,ticket:(q.match(/заявк|дефектов/g)||[]).length,rag:(q.match(/почему|как|какой|можно|что|провер|опасн|ремонт|момент|давлен/g)||[]).length};return Object.entries(scores).sort((a,b)=>b[1]-a[1])[0][0]}
export function latestSession(vehicle:Vehicle){return vehicle.sessions[vehicle.sessions.length-1]}
export function urgencyFor(session:Session){return (session.anomaly_score||0)>=.8?'high':(session.anomaly_score||0)>=.6?'medium':'low'}
