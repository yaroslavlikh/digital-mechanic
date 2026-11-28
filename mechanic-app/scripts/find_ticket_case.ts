import { vehicles, searchEvidenceGraph } from '../src/lib/engine'
import { validateEvidenceSet } from '../src/lib/graph'
let count=0
for(const vehicle of vehicles){
 for(const session of vehicle.sessions){
  if(session.status!=='anomaly'||session.signal_quality==='bad')continue
  const query=`${session.anomaly_title} ${session.description} проверка ремонт риск эксплуатация`
  const sources=searchEvidenceGraph(query,vehicle.engine_model)
  const facets=session.anomaly_type==='F02'?['value','procedure'] as const:['procedure'] as const
  const gate=validateEvidenceSet(sources,[...facets],session.anomaly_title||'')
  if(gate.status==='sufficient'){
   console.log(vehicle.vehicle_id,session.session_id,vehicle.engine_model,session.anomaly_type,session.anomaly_title,'sources',sources.length)
   if(++count>=10)process.exit(0)
  }
 }
}
console.log('total',count)
