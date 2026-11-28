import assert from 'node:assert/strict'
import test from 'node:test'
import { buildGraph, detectConflicts, detectFacets, evidencePrompt, expandEvidence, validateEvidenceSet } from '../src/lib/graph'
import { queryMatchesEvidence, type Chunk } from '../src/lib/engine'

const fixture: Chunk[] = [
 {id:'a',documentId:'rk',manual:'РК',engines:['X'],year:2025,pdfPage:10,text:'Проверьте давление. Подробности в пункте 5.2.'},
 {id:'b',documentId:'rk',manual:'РК',engines:['X'],year:2025,pdfPage:11,text:'5.2. Подготовка\nПодключите контрольный манометр.'},
 {id:'c',documentId:'rk',manual:'РК',engines:['X'],year:2025,pdfPage:12,text:'Продолжение процедуры и обязательное условие.'},
 {id:'other',documentId:'other',manual:'Другой',engines:['Y'],year:2025,pdfPage:1,text:'Неподходящий двигатель.'},
]
const ranked={...fixture[0],score:10}

test('граф создаёт продолжение и ссылку на пункт',()=>{
 const edges=buildGraph(fixture)
 assert.ok(edges.some(e=>e.from==='a'&&e.to==='b'&&e.relation==='section_ref'))
 assert.ok(edges.some(e=>e.from==='b'&&e.to==='c'&&e.relation==='continuation'))
})

test('расширение добавляет обязательный контекст и не смешивает двигатели',()=>{
 const result=expandEvidence([ranked],fixture,buildGraph(fixture),2,6)
 assert.ok(result.some(x=>x.id==='b'&&x.evidenceRole==='related'))
 assert.ok(result.some(x=>x.id==='c'))
 assert.ok(!result.some(x=>x.id==='other'))
})

test('без связей возвращается только первичное доказательство',()=>{
 const result=expandEvidence([ranked],fixture,[],1,6)
 assert.equal(result.length,1)
 assert.equal(result[0].evidenceRole,'primary')
})

test('prompt сохраняет страницу, происхождение и связь',()=>{
 const result=expandEvidence([ranked],fixture,buildGraph(fixture),1,6)
 const prompt=evidencePrompt(result)
 assert.match(prompt,/PDF-страница 11/)
 assert.match(prompt,/section_ref/)
 assert.match(prompt,/Подключите контрольный манометр/)
})

const requiredFixture=fixture.map(item=>item.id==='a'?{...item,text:'Проверьте давление в соответствии с пунктом 5.2.'}:item)
const requiredRanked={...requiredFixture[0],score:10}

test('requires блокирует контекст без обязательного пункта',()=>{
 const result=expandEvidence([requiredRanked],requiredFixture,[],1,6)
 const gate=validateEvidenceSet(result)
 assert.equal(gate.status,'insufficient')
 assert.ok(gate.missing.includes('5.2'))
})

test('requires разрешает контекст после добавления обязательного пункта',()=>{
 const result=expandEvidence([requiredRanked],requiredFixture,buildGraph(requiredFixture),1,6)
 const gate=validateEvidenceSet(result)
 assert.equal(gate.status,'sufficient')
 assert.deepEqual(gate.requiredIds,['b'])
 assert.ok(result.some(item=>item.id==='b'&&item.relation==='requires'))
})

test('requires не допускает потерю обязательного пункта при ограничении контекста',()=>{
 const extra=requiredFixture.map(item=>item.id==='b'?{...item,text:'5.2. Подготовка\nСоблюдайте пункт 7.1. Подключите манометр.'}:item)
 const withTarget=[...extra,{id:'d',documentId:'rk',manual:'РК',engines:['X'],year:2025,pdfPage:13,text:'7.1. Условие\nДвигатель должен быть остановлен.'}]
 const result=expandEvidence([requiredRanked],withTarget,buildGraph(withTarget),1,0)
 const gate=validateEvidenceSet(result)
 assert.equal(gate.status,'insufficient')
})

test('фасеты распознают норму, процедуру, условие и предупреждение',()=>{
 assert.deepEqual(detectFacets('Перед проверкой остановите двигатель. Давление 400 кПа.'),['value','procedure','condition','warning'])
})

test('gate блокирует процедуру без требуемой нормы',()=>{
 const result=expandEvidence([requiredRanked],requiredFixture,buildGraph(requiredFixture),1,6)
 const gate=validateEvidenceSet(result,['procedure','value'])
 assert.equal(gate.status,'insufficient')
 assert.deepEqual(gate.missingFacets,['value'])
})

test('gate пропускает норму и процедуру при наличии обеих',()=>{
 const result=expandEvidence([requiredRanked],requiredFixture,buildGraph(requiredFixture),1,6)
 const withValue=result.map(item=>item.id==='b'?{...item,text:'Подключите манометр. Давление должно быть 400 кПа.'}:item)
 const gate=validateEvidenceSet(withValue,['procedure','value'])
 assert.equal(gate.status,'sufficient')
})


const conflictItems=[
 {...fixture[0],id:'oil-a',text:'Давление масла должно быть 400 кПа.',score:4,evidenceRole:'primary' as const},
 {...fixture[1],id:'oil-b',text:'Давление масла должно быть 430 кПа.',score:4,evidenceRole:'primary' as const},
]

test('разные нормы давления масла вызывают conflict',()=>{
 const conflicts=detectConflicts(conflictItems)
 assert.equal(conflicts.length,1)
 assert.equal(conflicts[0].topic,'oil_pressure')
 const gate=validateEvidenceSet(conflictItems)
 assert.equal(gate.status,'conflict')
})

test('одинаковые нормы не считаются конфликтом',()=>{
 const same=[conflictItems[0],{...conflictItems[1],text:'Давление масла должно быть 400 кПа.'}]
 assert.equal(detectConflicts(same).length,0)
 assert.equal(validateEvidenceSet(same).status,'sufficient')
})

test('разные технические объекты не объединяются в конфликт',()=>{
 const different=[conflictItems[0],{...conflictItems[1],text:'Затяните болты крышек коренных подшипников моментом 430 Н·м.'}]
 assert.equal(detectConflicts(different).length,0)
})


test('конфликт постороннего узла не влияет на вопрос о давлении масла',()=>{
 const mixed=[conflictItems[0],{...fixture[2],id:'valve-a',text:'Зазор клапанов 0,3 мм.',evidenceRole:'related' as const},{...fixture[2],id:'valve-b',text:'Зазор клапанов 0,4 мм.',evidenceRole:'related' as const}]
 const gate=validateEvidenceSet(mixed,[],'Низкое давление масла')
 assert.equal(gate.status,'sufficient')
})


test('внебазовый предмет вопроса не совпадает с маркировкой деталей',()=>{
 assert.equal(queryMatchesEvidence('Какой цвет кабины разрешён при ремонте?','Маркировка деталей наносится краской перед ремонтом.'),false)
})

test('вопрос о давлении масла проходит предметную проверку',()=>{
 assert.equal(queryMatchesEvidence('Какое давление масла должно быть?','Давление масла должно быть 400 кПа.'),true)
})

test('вопрос о моменте затяжки проходит предметную проверку',()=>{
 assert.equal(queryMatchesEvidence('Какой момент затяжки крышек коренных подшипников?','Момент затяжки болтов крышек коренных подшипников — 430 Н·м.'),true)
})
