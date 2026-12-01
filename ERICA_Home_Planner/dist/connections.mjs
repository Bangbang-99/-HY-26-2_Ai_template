import { timeToSeconds } from './planner.mjs';
import coachReferences from './data/coach-reference.mjs';
import transferReferences from './data/transfer-reference.mjs';

export const routeInfo = [
  { id:'1', destination:'konkuk', title:'안산터미널 경유', endpoint:'충주 건국대 도착지', knownEndpoint:'안산터미널', coach:'안산터미널 → 충주 건국대 도착지', chips:[['bus','학교 셔틀',''],['walk','도보 3분',''],['bus','충주행 버스','intercity']], missing:'충주행 버스 시간표를 확인해 주세요.', sourceNote:'건국대 도착지는 인터뷰에서 확인한 경로입니다. 현재 운행과 정확한 승하차 지점은 예매처에서 확인해 주세요.' },
  { id:'2', destination:'terminal', title:'수원터미널 경유', endpoint:'충주터미널', knownEndpoint:'수원역', coach:'수원터미널 → 충주터미널', connector:'수원역 승강장 → 수원터미널 시외버스 승차장', connectorLabel:'수원역 → 수원터미널 연결 시간', connectorHelp:'정류장까지 걷기 + 시내버스 대기·탑승 + 터미널 승차장까지 이동을 모두 포함한 예상 시간입니다. 900·7-1·13-5·88·5번 등 같은 방향 노선을 확인했습니다.', chips:[['bus','학교 셔틀',''],['train','수인분당선','suin'],['bus','시내버스',''],['bus','충주행 버스','intercity']], missing:'시내버스 연결 시간과 충주행 버스 시간표를 채워 주세요.', sourceNote:'시내버스 승차: 수원역6번출구.AK플라자(03196) → 하차: 수원버스터미널(02224). 배차간격은 실제 대기시간으로 사용하지 않습니다.' },
  { id:'3', destination:'terminal', title:'고속터미널역 경유', endpoint:'충주터미널', knownEndpoint:'동작역', coach:'고속터미널역 인근 확인한 출발 터미널 → 충주터미널', connector:'동작역 4호선 도착 → 충주행 버스 승차장', connectorLabel:'동작역 → 충주행 버스 승차장 연결 시간', connectorHelp:'동작역 4→9호선 환승 도보 + 9호선 대기·탑승 + 고속터미널역에서 실제 버스 승차장까지 이동을 모두 포함한 예상 시간입니다. 센트럴시티 등 충주행 버스의 정확한 출발 터미널을 먼저 확인하세요.', chips:[['bus','학교 셔틀',''],['train','4호선','line4'],['train','9호선 연결','line9'],['bus','충주행 버스','intercity']], missing:'9호선 연결 시간과 충주행 버스 시간표를 채워 주세요.', sourceNote:'한대앞 → 동작은 4호선 실제 시간표를 사용합니다. 동작 → 고속터미널은 9호선 도착 시각이 미확보되어, 입력한 연결 시간을 사용합니다. 출발 터미널은 별도 확인이 필요합니다.' },
];

export function validManualTrips(value){
  if(!Array.isArray(value))return null;
  const trips=value.filter(t=>Number.isSafeInteger(t?.departureSeconds)&&Number.isSafeInteger(t?.arrivalSeconds)&&t.departureSeconds>=0&&t.arrivalSeconds>t.departureSeconds&&t.arrivalSeconds<=172800);
  return trips.length?trips:null;
}

export function referenceCoach(routeId, {date, day}) {
  if (routeId === '1') return transferReferences.ansan;
  if (routeId === '2') return coachReferences['2'][0];
  const examples = coachReferences['3'];
  return examples.find(group => group.date === date) ?? examples[day === 'weekday' ? 0 : 1];
}

const transferEstimates = {'2':30, '3':25};

export function buildRoute(info,q,datasets,manual={}, {useReferences = false} = {}){
  const reference = useReferences ? referenceCoach(info.id, q) : null;
  const shuttleDay=q.day==='weekday'?'weekday':'weekendHoliday';
  const key=info.id==='1'?'arts':'handae';
  const shuttle= datasets.shuttle.periods[q.period]?.[shuttleDay]?.[key];
  const segments=[{id:'shuttle',type:'scheduled',mode:'shuttle',label:`학교 셔틀 · 셔틀콕 → ${info.id==='1'?'예술인APT':'한대앞역'}`,from:'셔틀콕',to:info.id==='1'?'예술인APT':'한대앞역',provenance:'official',trips:shuttle?.map(t=>({departureSeconds:t.departureMinutes*60,arrivalSeconds:t.arrivalMinutes*60,routeLabel:t.routeLabel}))??null}];
  if(info.id==='1'){
    segments.push({id:'walk-arts',type:'duration',mode:'walk',label:'예술인 정류장 → 안산터미널',from:'예술인APT',to:'안산터미널',durationSeconds:180,provenance:'user_fixed'});
  }else{
    segments.push({id:'walk-handae',type:'duration',mode:'walk',label:'한대앞역 셔틀 정류장 → 열차 승강장',from:'한대앞역 셔틀 정류장',to:'한대앞역 승강장',durationSeconds:180,provenance:'user_fixed'});
    const railKey=info.id==='2'?'suin':'line4';
    const rail=datasets.rail.segments[railKey];
    segments.push({id:'rail',type:'scheduled',mode:'train',label:`${rail.name} · 한대앞 → ${rail.destination}`,from:'한대앞역',to:rail.destination+'역',provenance:'official',trips:rail[q.day]?.map(t=>({...t}))??null});
    const connector=Number(manual.connectorMinutes);
    const hasConnector=manual.connectorMinutes!==undefined&&manual.connectorMinutes!==''&&Number.isFinite(connector)&&connector>=1&&connector<=360;
    segments.push({id:'connector',type:'duration',mode:'connection',countsAsBoarding:true,label:info.connector,from:rail.destination+'역',to:info.id==='2'?'수원터미널 승차장':'확인한 충주행 버스 승차장',durationSeconds:hasConnector?Math.round(connector*60):useReferences?transferEstimates[info.id]*60:null,provenance:hasConnector?'user_estimate':'reference_estimate',reason:info.id==='2'?'정류장까지 걷기, 시내버스 대기·탑승, 터미널 내부 이동을 포함한 연결 시간이 필요합니다.':'동작역 환승, 9호선 대기·탑승, 실제 버스 승차장까지의 연결 시간이 필요합니다.'});
  }
  const manualTrips=validManualTrips(manual.trips);
  segments.push({id:'coach',type:'scheduled',mode:'coach',label:`충주행 버스 · ${info.coach}`,from:info.id==='1'?'안산터미널':info.id==='2'?'수원터미널':'확인한 출발 터미널',to:info.endpoint,provenance:manualTrips?'user_schedule':'reference_schedule',source:manualTrips?(manual.source||''):(reference?.source??''),referenceBasis:manualTrips?null:(reference?.basis??reference?.date),trips:manualTrips??reference?.trips??null,reason:'해당 날짜의 충주행 버스 출발·도착 시각을 확인해 등록해 주세요.'});
  return {...info,label:info.title,segments};
}

export function parseCoachTrips(text){
  const lines=text.trim().split('\n').map(l=>l.trim()).filter(Boolean);
  if(!lines.length)return null;
  return lines.map((line,i)=>{
    const match=/^(\d{1,2}:\d{2}(?::\d{2})?)\s*(?:,|→|->|\s+)\s*(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(line);
    if(!match)throw new Error(`${i+1}번째 줄을 ‘출발 HH:MM, 도착 HH:MM’ 형식으로 입력해 주세요.`);
    let departureSeconds,arrivalSeconds;
    try{departureSeconds=timeToSeconds(match[1]);arrivalSeconds=timeToSeconds(match[2]);}catch{throw new Error(`${i+1}번째 줄의 시각을 확인해 주세요.`);}
    if(departureSeconds>=86400)throw new Error(`${i+1}번째 줄: 버스 출발은 선택한 날짜의 00:00~23:59로 입력해 주세요.`);
    if(arrivalSeconds<=departureSeconds||arrivalSeconds>172800)throw new Error(`${i+1}번째 줄: 도착 시각은 출발 이후여야 합니다. 다음 날은 24:30처럼 표시하세요.`);
    return {departureSeconds,arrivalSeconds};
  });
}
