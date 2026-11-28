import type { Chunk, RankedChunk } from './engine'

export type Relation = 'same_page' | 'continuation' | 'section_ref' | 'related_manual' | 'requires'
export type GraphEdge = { from: string; to: string; relation: Relation }
export type EvidenceChunk = RankedChunk & {
  evidenceRole: 'primary' | 'related'
  via?: string
  relation?: Relation
  depth?: number
  requiredIds?: string[]
  missingRequirements?: string[]
}
export type ConflictEvidence = { topic: string; ids: string[]; variants: string[] }
export type EvidenceGate = { status: 'sufficient' | 'insufficient' | 'conflict'; requiredIds: string[]; missing: string[]; missingFacets: EvidenceFacet[]; conflicts: ConflictEvidence[]; reason: string }
export type EvidenceFacet = 'value' | 'procedure' | 'condition' | 'warning'

export function detectFacets(text: string): EvidenceFacet[] {
 const normalized=text.toLowerCase().replaceAll('ё','е')
 const facets:EvidenceFacet[]=[]
 if (/\d+(?:[,.]\d+)?\s*(?:кпа|мпа|н[·\s]*м|кгс|мм|см|об\s*\/\s*мин|оборот|°|град|%)/iu.test(normalized)) facets.push('value')
 if (/провер|подключ|отверн|замен|отрегулир|затян|измер|установ|сним|очист|выполн|подготов/iu.test(normalized)) facets.push('procedure')
 if (/\bесли\b|\bпри\b|перед|после|только|не ранее|не позднее|должен|услови/iu.test(normalized)) facets.push('condition')
 if (/запрещ|опасн|осторож|немедленно|останов|не допуск|внимание|предупрежд/iu.test(normalized)) facets.push('warning')
 return facets
}

function topicKey(text:string){
 const value=text.toLowerCase().replaceAll('ё','е')
 if(/давлен[а-я]*\s+масл|масл[а-я]*\s+давлен/.test(value))return 'oil_pressure'
 if(/крышк[а-я]*[\s\S]{0,60}коренн[а-я]*[\s\S]{0,30}подшип|болт[а-я]*[\s\S]{0,30}коренн[а-я]*[\s\S]{0,30}подшип/.test(value))return 'main_bearing_caps'
 if(/клапан/.test(value)&&/зазор|регулиров|останов|холодн/.test(value))return 'valve_adjustment'
 return null
}

function valueVariants(text:string){
 const normalized=text.toLowerCase().replaceAll('ё','е').replace(',','.')
 return [...new Set([...normalized.matchAll(/\d+(?:\.\d+)?\s*(?:кпа|мпа|н[·\s]*м|кгс(?:·|\s)*м|мм|см|об\s*\/\s*мин|%)/giu)].map(match=>match[0].replace(/\s+/g,'')))]
}

export function detectConflicts(items:Array<RankedChunk & Partial<EvidenceChunk>>,focus=''):ConflictEvidence[]{
 const normalizedFocus=focus.toLowerCase().replaceAll('ё','е')
 const focusTopics=new Set<string>()
 if(/давлен[а-я]*\s+масл|масл[а-я]*\s+давлен/.test(normalizedFocus))focusTopics.add('oil_pressure')
 if(/крышк|коренн|подшип/.test(normalizedFocus))focusTopics.add('main_bearing_caps')
 if(/клапан|зазор/.test(normalizedFocus))focusTopics.add('valve_adjustment')
 const groups=new Map<string,typeof items>()
 for(const item of items){const topic=topicKey(item.text);if(topic&&(!focusTopics.size||focusTopics.has(topic)))groups.set(topic,[...(groups.get(topic)||[]),item])}
 const conflicts:ConflictEvidence[]=[]
 for(const [topic,group] of groups){
  const variants=[...new Set(group.flatMap(item=>valueVariants(item.text)))]
  const ids=[...new Set(group.map(item=>item.id))]
  if(variants.length>1&&ids.length>1)conflicts.push({topic,ids,variants})
 }
 return conflicts
}

function sectionReferences(text: string) {
  const refs = new Set<string>()
  const patterns = [
    /(?:раздел(?:е|а|у|ы|ов|ом)?|пункт(?:е|а|у|ы|ов|ом)?|п\.|пп\.)\s*(\d+(?:\.\d+)+)/giu,
    /(?:^|\n)\s*(\d+(?:\.\d+)+)\.?\s+[А-ЯA-Z]/gu,
  ]
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) refs.add(match[1])
  return [...refs]
}

function requiredSectionReferences(text: string) {
  const refs = new Set<string>()
  const pattern = /(?:в\s+соответствии\s+с|согласно|по)\s+(?:пункт(?:е|а|у|ы|ов|ом)?|раздел(?:е|а|у|ы|ов|ом)?)\s*(\d+(?:\.\d+)+)/giu
  for (const match of text.matchAll(pattern)) refs.add(match[1])
  return [...refs]
}

export function buildGraph(chunks: Chunk[]): GraphEdge[] {
  const byDocument = new Map<string, Chunk[]>()
  for (const chunk of chunks) {
    const list = byDocument.get(chunk.documentId) || []
    list.push(chunk)
    byDocument.set(chunk.documentId, list)
  }
  const edges = new Map<string, GraphEdge>()
  function add(from: string, to: string, relation: Relation) {
    if (from === to) return
    const priority: Record<Relation, number> = { requires: 5, section_ref: 4, related_manual: 3, continuation: 2, same_page: 1 }
    const existing = [...edges.entries()].find(([, edge]) => (edge.from === from && edge.to === to) || (edge.from === to && edge.to === from))
    if (existing && priority[existing[1].relation] >= priority[relation]) return
    if (existing) edges.delete(existing[0])
    edges.set(`${from}|${to}|${relation}`, { from, to, relation })
  }
  for (const list of byDocument.values()) {
    const ordered = [...list].sort((a, b) => a.pdfPage - b.pdfPage || a.id.localeCompare(b.id, undefined, { numeric: true }))
    for (let i = 0; i < ordered.length; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        if (ordered[i].pdfPage === ordered[j].pdfPage) add(ordered[i].id, ordered[j].id, 'same_page')
        else break
      }
      if (ordered[i + 1]) add(ordered[i].id, ordered[i + 1].id, 'continuation')
    }
    for (const source of list) {
      const required = new Set(requiredSectionReferences(source.text))
      for (const reference of sectionReferences(source.text)) {
        const target = list.find(candidate => candidate.id !== source.id && new RegExp(`(?:^|\\n)\\s*${reference.replaceAll('.', '\\.')}\\.?\\s`, 'u').test(candidate.text))
        if (target) add(source.id, target.id, required.has(reference) ? 'requires' : 'section_ref')
      }
    }
  }
  return [...edges.values()]
}

export function expandEvidence(primary: RankedChunk[], chunks: Chunk[], edges: GraphEdge[], maxDepth = 1, maxExtra = 8): EvidenceChunk[] {
  const byId = new Map(chunks.map(chunk => [chunk.id, chunk]))
  const adjacency = new Map<string, { id: string; relation: Relation }[]>()
  for (const edge of edges) {
    adjacency.set(edge.from, [...(adjacency.get(edge.from) || []), { id: edge.to, relation: edge.relation }])
    adjacency.set(edge.to, [...(adjacency.get(edge.to) || []), { id: edge.from, relation: edge.relation }])
  }
  const result: EvidenceChunk[] = primary.map(chunk => ({ ...chunk, evidenceRole: 'primary' }))
  const visited = new Set(primary.map(chunk => chunk.id))
  let frontier = primary.map(chunk => chunk.id)
  for (let depth = 1; depth <= maxDepth && result.length < primary.length + maxExtra; depth++) {
    const next: string[] = []
    for (const id of frontier) {
      const parent = result.find(chunk => chunk.id === id) || primary.find(chunk => chunk.id === id)
      for (const link of adjacency.get(id) || []) {
        if (visited.has(link.id)) continue
        const chunk = byId.get(link.id)
        if (!chunk) continue
        visited.add(link.id)
        next.push(link.id)
        result.push({ ...chunk, score: (parent?.score || 0) * (link.relation === 'requires' ? 0.9 : link.relation === 'section_ref' ? 0.8 : 0.6), evidenceRole: 'related', via: id, relation: link.relation, depth })
        if (result.length >= primary.length + maxExtra) break
      }
      if (result.length >= primary.length + maxExtra) break
    }
    frontier = next
  }
  return result.map(item => {
    const requiredIds = edges.filter(edge => edge.from === item.id && edge.relation === 'requires').map(edge => edge.to)
    const presentTargets = new Set(requiredIds)
    const missingRequirements = requiredSectionReferences(item.text).filter(reference => !presentTargets.has(reference) && !requiredIds.some(id => {
      const target = byId.get(id)
      return target && new RegExp(`(?:^|\\n)\\s*${reference.replaceAll('.', '\\.')}\\.?\\s`, 'u').test(target.text)
    }))
    return { ...item, requiredIds, missingRequirements }
  })
}

export function validateEvidenceSet(items: Array<RankedChunk & Partial<EvidenceChunk>>, requiredFacets: EvidenceFacet[] = [], focus = ''): EvidenceGate {
  const present = new Set(items.map(item => item.id))
  const requiredIds = [...new Set(items.flatMap(item => item.requiredIds || []))]
  const missing = [...new Set(items.flatMap(item => item.missingRequirements || []))]
  const absent = requiredIds.filter(id => !present.has(id))
  const unresolved = [...missing, ...absent]
  const availableFacets = new Set(items.flatMap(item => detectFacets(item.text)))
  const missingFacets = requiredFacets.filter(facet => !availableFacets.has(facet))
  const conflicts = detectConflicts(items, focus)
  if (!items.some(item => item.evidenceRole === 'primary')) return { status: 'insufficient', requiredIds, missing: unresolved, missingFacets, conflicts, reason: 'Нет основного фрагмента руководства.' }
  if (unresolved.length) return { status: 'insufficient', requiredIds, missing: unresolved, missingFacets, conflicts, reason: 'Не все обязательные пункты найдены и добавлены в контекст.' }
  if (missingFacets.length) return { status: 'insufficient', requiredIds, missing: [], missingFacets, conflicts, reason: `В контексте нет обязательных типов доказательств: ${missingFacets.join(', ')}.` }
  if (conflicts.length) return { status: 'conflict', requiredIds, missing: [], missingFacets: [], conflicts, reason: `Источники содержат разные значения по одному объекту: ${conflicts.map(conflict => conflict.topic).join(', ')}.` }
  return { status: 'sufficient', requiredIds, missing: [], missingFacets: [], conflicts: [], reason: requiredIds.length || requiredFacets.length ? 'Обязательные пункты и типы доказательств присутствуют.' : 'Обязательных связей и фасетов не задано; полнота содержания проверяется отдельно.' }
}

export function evidencePrompt(items: EvidenceChunk[]) {
  const gate = validateEvidenceSet(items)
  const header = `Проверка полноты: ${gate.status}. ${gate.reason}`
  return [header, ...items.map(item => {
    const relation = item.evidenceRole === 'primary' ? 'Основной найденный фрагмент' : `Связанный фрагмент: ${item.relation}, через ${item.via}`
    const required = item.requiredIds?.length ? `\nОбязательные пункты: ${item.requiredIds.join(', ')}` : ''
    const facets = detectFacets(item.text)
    return `[${item.id}]\n${relation}\nФасеты: ${facets.join(', ') || 'не классифицировано'}\nИсточник: ${item.manual}, PDF-страница ${item.pdfPage}${required}\nТекст:\n${item.text}`
  })].join('\n\n---\n\n')
}
