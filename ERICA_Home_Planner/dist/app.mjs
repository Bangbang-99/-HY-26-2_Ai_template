import coachReferences from './data/coach-reference.mjs';
import transferReferences from './data/transfer-reference.mjs';
import { planRoute, timeToSeconds, formatTime } from './planner.mjs';
import { routeInfo, buildRoute, referenceCoach, validManualTrips, parseCoachTrips } from './connections.mjs';

const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const STORE = 'erica-homebound-v1';

let datasets;
let state = { query:null, results:[], line:'suin', tableLimit:14, editingRoute:null, expanded:new Set(), manual:{}, storageAvailable:true };

const iconPaths = {
  bus:'<rect x="4" y="3" width="16" height="16" rx="3"/><path d="M4 11h16M8 19v2m8-2v2M8 15h.01M16 15h.01M8 6h8"/>',
  train:'<rect x="5" y="3" width="14" height="15" rx="4"/><path d="M5 11h14M8 21l2-3m6 3-2-3M9 15h.01M15 15h.01"/>',
  walk:'<circle cx="14" cy="4" r="2"/><path d="m7 21 4-7m0-5-2 5 5 3 1 4M5 11l4-2 3-2 3 4 4 1"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
  pin:'<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
};
function icon(name){return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name]??iconPaths.info}</svg>`;}
$$('[data-icon]').forEach(node=>{node.innerHTML=icon(node.dataset.icon);});

function readStore(){try{const parsed=JSON.parse(localStorage.getItem(STORE)||'{}');state.manual=parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{};}catch{state.manual={};state.storageAvailable=false;}}
function writeStore(){try{localStorage.setItem(STORE,JSON.stringify(state.manual));return true;}catch{state.storageAvailable=false;toast('저장 공간을 사용할 수 없어 이번 화면에서만 적용합니다.');return false;}}
function toast(message){const el=$('#toast');el.textContent=message;el.hidden=false;clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>{el.hidden=true;},3800);}
function todayKorea(){return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
function autoDay(date){const d=new Date(date+'T12:00:00+09:00').getUTCDay();return d===0?'holiday':d===6?'saturday':'weekday';}
function humanDate(date){const [y,m,d]=date.split('-').map(Number);return `${y}.${String(m).padStart(2,'0')}.${String(d).padStart(2,'0')}`;}
function minutesLabel(seconds){if(seconds===null||seconds===undefined)return '—';const min=Math.ceil(seconds/60);return min>=60?`${Math.floor(min/60)}시간${min%60?` ${min%60}분`:''}`:`${min}분`;}
function timeLabel(seconds){return formatTime(seconds,{showSeconds:'auto'});}
function queryInput(){
  const date=$('#travel-date').value, ready=$('#ready-time').value, deadline=$('#deadline').value.trim();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw new Error('귀가 날짜를 선택해 주세요.');
  if(date<'2026-08-22')throw new Error('등록한 전철 표준 시간표는 2026년 8월 22일부터 적용됩니다. 이후 날짜를 선택해 주세요.');
  if(!ready)throw new Error('셔틀콕에서 출발 가능한 시각을 입력해 주세요.');
  const readySeconds=timeToSeconds(ready), buffer=Number($('#buffer').value);
  if(!Number.isInteger(buffer)||buffer<0||buffer>60)throw new Error('추가 환승 여유는 0~60분으로 입력해 주세요.');
  let deadlineSeconds=null;
  if(deadline){try{deadlineSeconds=timeToSeconds(deadline);}catch{throw new Error('도착 희망 시각은 HH:MM 형식으로 입력해 주세요. 다음 날은 24:30처럼 표시합니다.');}if(deadlineSeconds>172800)throw new Error('도착 희망 시각은 48:00 이내로 입력해 주세요.');if(deadlineSeconds<readySeconds)throw new Error('도착 희망 시각이 출발보다 이릅니다. 다음 날이면 24:00 이후 시각을 입력해 주세요.');}
  return {date,readySeconds,bufferSeconds:buffer*60,deadlineSeconds,destination:$('#destination').value,period:$('#period').value,day:$('#day-type').value};
}
function getManual(routeId,date){const value=state.manual[`${date}:${routeId}`];return value&&typeof value==='object'?value:{};}


function renderPlans(){
  const error=$('#form-error');error.hidden=true;
  let q;
  try{q=queryInput();}catch(e){error.textContent=e.message;error.hidden=false;return false;}
  state.query=q;
  state.results=routeInfo.map(info=>{const route=buildRoute(info,q,datasets,getManual(info.id,q.date),{useReferences:true});return {...planRoute(route,q),info,route};});
  let results=state.results.filter(r=>q.destination==='all'||r.info.destination===q.destination);
  // Across different endpoints a time ranking would be misleading. Keep the
  // two endpoints grouped; only rank comparable, fully calculated arrivals.
  if(q.destination!=='all')results.sort((a,b)=>(a.status==='complete'?0:1)-(b.status==='complete'?0:1)||(a.arrivalSeconds??Infinity)-(b.arrivalSeconds??Infinity)||Number(a.id)-Number(b.id));
  else results.sort((a,b)=>a.info.destination===b.info.destination?((a.status==='complete'?0:1)-(b.status==='complete'?0:1)||(a.arrivalSeconds??Infinity)-(b.arrivalSeconds??Infinity)||Number(a.id)-Number(b.id)):Number(a.id)-Number(b.id));
  $('#route-count').textContent=`${results.length}개 경로`;
  const period={semester:'학기 중',session:'계절학기',vacation:'방학 중'}[q.period],day={weekday:'평일',saturday:'토요일',holiday:'일·공휴일'}[q.day];
  $('#query-summary').textContent=`${humanDate(q.date)} · ${timeLabel(q.readySeconds)} 이후 · ${period} ${day} · 여유 ${q.bufferSeconds/60}분`;
  $('#plan-notice p').textContent='첨부 시간표와 환승 추정값으로 자동 계산합니다. 이용일의 실제 운행과 좌석은 예매처에서 확인하세요.';
  $('#route-results').innerHTML=results.map(renderRoute).join('')||'<p class="empty-routes">이 도착지에 등록된 경로가 없습니다.</p>';
  return true;
}
function renderRoute(result){
  const {info,status,legs}=result;
  const complete=status==='complete',partial=status==='partial';
  const motion=legs.filter(l=>l.type!=='wait');
  const last=motion.at(-1);
  const hasKnown=motion.length>0;
  const arrival=complete?result.arrivalSeconds:hasKnown?result.lastKnownArrivalSeconds:null;
  const place=complete?info.endpoint:last?.to??'';
  const headline=arrival!==null?`${esc(timeLabel(arrival))}<small>${esc(place)}${complete?' 도착':'까지'}</small>`:'<span class="unavailable-text">연결 가능한 편이 없어요</span>';
  const coach = result.route.segments.find(segment => segment.id === 'coach');
  const connector = result.route.segments.find(segment => segment.id === 'connector');
  const assumptions = [];
  if (coach.referenceBasis) assumptions.push(`버스 참고표 ${coach.referenceBasis}`);
  if (connector?.provenance === 'reference_estimate') assumptions.push(`환승 약 ${minutesLabel(connector.durationSeconds)} 가정`);
  const statusText=complete?(assumptions.length?'참고 계산':'입력값으로 계산'):partial?'일부 구간만 계산':'시간표상 연결편 없음';
  const badge=complete&&result.deadlineMet!==null?(result.deadlineMet?'도착 희망 시각 충족':'도착 희망 시각 초과'):statusText;
  const start=result.departureSeconds!==null?`셔틀콕 ${esc(timeLabel(result.departureSeconds))} 출발`:'등록한 운행표 기준';
  const needed = [];
  if (result.missing.some(step => step.segmentId === 'connector')) needed.push('터미널까지 이동 시간');
  if (result.missing.some(step => step.segmentId === 'coach')) needed.push('충주행 버스 시간표');
  const nextStep = needed.length ? `입력 필요 · ${needed.join(' · ')}` : result.missing[0]?.label;
  const titleLabel=complete?'최종 도착 예정':hasKnown?'중간 도착 예정':'운행표 확인 결과';
  const knownTime=arrival!==null?arrival-state.query.readySeconds:null;
  const summary=complete?`입력 시각부터 ${minutesLabel(result.elapsedSeconds)} · 출발 전 대기 ${minutesLabel(result.initialWaitSeconds)} 포함`:partial?`최종 도착지: ${info.endpoint}`:result.reason;
  const expanded=state.expanded.has(info.id);
  const registeredSource=coach.source;
  return `<article class="route-card ${status}" data-route="${info.id}" aria-labelledby="route-title-${info.id}"><div class="route-card-top"><div class="route-card-title"><span class="route-index">0${info.id}</span><h3 id="route-title-${info.id}">${esc(info.title)}</h3></div><span class="status-tag ${status}">${esc(badge)}</span></div><div class="route-main"><div><p class="arrival-label">${titleLabel}</p><div class="route-arrival">${headline}</div><p class="route-subtitle">${start}${complete?` · 환승 ${result.transferCount}회`:''}</p></div><div class="route-duration"><strong>${knownTime===null?'—':minutesLabel(knownTime)}</strong><small>${complete?'입력 시각부터':'확인한 구간까지'}</small></div></div><div class="route-strip">${info.chips.map(([name,text,style],i)=>`${i?'<span class="strip-arrow">›</span>':''}<span class="transport-chip ${style} ${style==='intercity'&&!complete?'unknown':''}">${icon(name)}${esc(text)}</span>`).join('')}</div>${assumptions.length?`<p class="route-assumptions">${esc(assumptions.join(' · '))}</p>`:''}<div class="route-card-bottom"><p>${esc(partial?nextStep:summary)}</p><div class="route-card-actions"><button type="button" class="details-toggle" data-details="${info.id}" aria-controls="details-${info.id}" aria-expanded="${expanded}">상세 ${expanded?'−':'+'}</button><button type="button" class="text-button" data-edit="${info.id}">계산 조건 수정</button></div></div><div class="route-details" id="details-${info.id}" ${expanded?'':'hidden'}>${renderTimeline(result)}<p class="route-source-note">${esc(info.sourceNote)}</p>${registeredSource?`<p class="route-source-note">${esc(coach.referenceBasis?'참고표 출처':humanDate(state.query.date)+' 등록 출처')}: ${esc(registeredSource)}</p>`:''}<p class="route-source-note">${complete?`확인된 도보 ${minutesLabel(result.walkingSeconds)} · 확인된 대기 ${minutesLabel(result.waitingSeconds)}(학교 출발 전 포함, 추정 환승 구간 내부 대기 제외)`:'부분 결과는 충주 도착 예정 시각이 아닙니다.'} · <a href="#sources">데이터 근거 확인</a></p></div>${renderCoachReference(info.id)}</article>`;
}
const won = new Intl.NumberFormat('ko-KR');
function renderCoachReference(id) {
  const notes = {
    '1': '엑셀 운행편은 충주공용버스터미널에 도착합니다. 이 카드의 건국대 정류장 경로 계산에는 사용할 수 없습니다.',
    '2': '자료 기준일은 참고표의 갱신일입니다. 기본 계산에 적용하며, 귀가 날짜의 운행편은 예매처에서 확인하세요.',
    '3': '자료와 날짜가 일치하면 해당 표를 적용하고, 다른 날은 평일·주말 구분에 따라 예시를 적용합니다. 실제 운행과 좌석은 코버스에서 확인하세요.',
  };
  const groups = coachReferences[id].map(group => {
    const rows = group.trips.map(trip => `<tr><td>${timeLabel(trip.departureSeconds)}</td><td>${timeLabel(trip.arrivalSeconds)}</td><td>${esc(trip.grade)}</td><td>${won.format(trip.fare)}원</td></tr>`).join('');
    return `<h4>${humanDate(group.date)} · ${esc(group.origin)} → ${esc(group.destination)}</h4><div class="table-scroll"><table aria-label="${humanDate(group.date)} 출발편"><thead><tr><th scope="col">출발</th><th scope="col">도착</th><th scope="col">등급</th><th scope="col">성인 요금</th></tr></thead><tbody>${rows}</tbody></table></div><a class="text-button" href="${esc(group.source)}" target="_blank" rel="noopener noreferrer">참고표 원문</a>`;
  }).join('');
  const extra = id === '1' ? renderTransferTable(transferReferences.ansan)
    : id === '3' ? `<p>동서울터미널의 건국대행은 별도 노선입니다. 센트럴시티 경유 계산에는 적용되지 않습니다.</p>${renderTransferTable(transferReferences.dongseoul)}` : '';
  return `<details class="coach-reference"><summary>충주행 버스 참고 시간표</summary>${id === '1' ? extra : ''}<p>${notes[id]}</p>${groups}${id === '3' ? extra : ''}</details>`;
}
function renderTransferTable(group) {
  const operatorColumn = Boolean(group.trips[0]?.operator);
  const rows = group.trips.map(trip => `<tr><td>${timeLabel(trip.departureSeconds)}</td><td>${timeLabel(trip.arrivalSeconds)}</td>${operatorColumn ? `<td>${esc(trip.operator)}</td>` : ''}</tr>`).join('');
  return `<h4>${esc(group.origin)} → ${esc(group.destination)}</h4><p>${esc(group.basis)} · <a href="${esc(group.source)}" target="_blank" rel="noopener noreferrer">참고표 원문</a></p><div class="table-scroll"><table aria-label="${esc(group.origin)} 출발편"><thead><tr><th scope="col">출발</th><th scope="col">도착</th>${operatorColumn ? '<th scope="col">운수사</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>`;

}
function renderTimeline(result){
  const legs=result.legs;
  const items=legs.map(leg=>{
    const wait=leg.type==='wait',estimate=leg.provenance==='user_estimate',referenceEstimate=leg.provenance==='reference_estimate';
    const detail=wait?`${minutesLabel(leg.durationSeconds)} 대기 · 추가 환승 여유 ${leg.bufferSeconds/60}분 포함`:leg.type==='scheduled'?`${esc(timeLabel(leg.departureSeconds))} → ${esc(timeLabel(leg.arrivalSeconds))}${leg.trip.train?` · ${esc(leg.trip.train)}`:''}${leg.trip.routeLabel?` · ${esc(leg.trip.routeLabel)}`:''}${leg.provenance==='user_schedule'?' · 직접 등록한 운행편':leg.provenance==='reference_schedule'?' · 첨부 참고 시간표':' · 공식 표준 시간표'}`:`${minutesLabel(leg.durationSeconds)} · ${estimate?'직접 입력한 예상 시간':referenceEstimate?'기본 환승 추정값':'사용자 제공 도보 시간'}`;
    return `<li class="${wait?'wait-step':''}"><span class="timeline-time">${esc(timeLabel(leg.departureSeconds))}</span><span class="timeline-dot"></span><div class="timeline-content"><strong>${esc(leg.label)}</strong><p>${detail}</p></div></li>`;
  });
  if(result.status==='partial'){
    const missing=result.missing;
    items.push(`<li class="missing-step"><span class="timeline-time">확인 필요</span><span class="timeline-dot"></span><div class="timeline-content"><strong>${esc(missing[0]?.label||'다음 연결 구간')}</strong><p>${esc(missing[0]?.reason||'시간표를 확인해 입력해 주세요.')}${missing.length>1?'<br>이후 충주행 버스의 출발·도착 시각도 필요합니다.':''}</p></div></li>`);
  }else if(result.status==='unavailable'){
    items.push(`<li class="missing-step"><span class="timeline-time">연결 불가</span><span class="timeline-dot"></span><div class="timeline-content"><strong>확인한 시간표 내 연결 가능한 편 없음</strong><p>${esc(result.reason)} 현재 시각이나 환승 여유를 조정해 다시 계산할 수 있습니다.</p></div></li>`);
  }else{
    items.push(`<li><span class="timeline-time">${esc(timeLabel(result.arrivalSeconds))}</span><span class="timeline-dot"></span><div class="timeline-content"><strong>${esc(result.info.endpoint)} 도착 예정</strong><p>충주 도착 후 집까지 이동은 포함하지 않습니다.</p></div></li>`);
  }
  return `<ol class="timeline">${items.join('')}</ol>`;
}
function setView(view, { moveFocus = false } = {}){
  if (!['plan','results','timetable','sources'].includes(view)) view = 'plan';
  if (view === 'results' && !state.hasOpenedResults) view = 'plan';
  $$('.view').forEach(el=>el.hidden=el.id!==`view-${view}`);
  $$('.nav-link').forEach(el=>{const active=el.dataset.view===(view==='results'?'plan':view);el.classList.toggle('active',active);if(active)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
  if(view==='timetable'&&datasets)renderTimetable();
  window.scrollTo({top:0,behavior:'instant'});
  if (moveFocus && view === 'results') $('#results-title').focus?.({preventScroll:true});
  if (moveFocus && view === 'plan') $('#travel-date').focus?.({preventScroll:true});
}
function renderTimetable(){
  const day=$('#table-day').value;
  const after=$('#table-after').value?timeToSeconds($('#table-after').value):0;
  const is9=state.line==='line9';
  const source=is9?datasets.line9.segments.line9:datasets.rail.segments[state.line];
  const all=source[day]??[];
  const filtered=all.filter(t=>(is9?t.departureSec:t.departureSeconds)>=after);
  const visible=filtered.slice(0,state.tableLimit);
  const sourceUrl=is9?datasets.line9.metadata.sourceUrl:source.sourceUrl;
  $('#table-source').href=sourceUrl;
  $('#timetable-meta').innerHTML=`<strong>${is9?'2026.11.16':'2026.08.22'} 시행 표준 시간표</strong> · ${is9?'동작역 중앙보훈병원 방면 출발표':`${esc(source.origin)} → ${esc(source.destination)} 도달편`} · 전체 ${all.length}편 중 ${filtered.length}편${is9?' · 분 단위 자료':''}`;
  $('#timetable-body').innerHTML=visible.map((t,i)=>{
    const dep=is9?t.departureSec:t.departureSeconds;
    return `<tr><td>${esc(timeLabel(dep))}${i===0?'<span class="next-train">다음 편</span>':''}</td><td>${is9?'확인 필요':esc(timeLabel(t.arrivalSeconds))}</td><td>${is9?'—':minutesLabel(t.arrivalSeconds-t.departureSeconds)}</td><td>${is9?(t.type==='express'?'급행':'일반'):esc(t.train)}</td><td>${esc(t.destination)}</td></tr>`;
  }).join('')||'<tr><td colspan="5" class="empty-row">선택한 시각 이후에 등록된 운행편이 없습니다.</td></tr>';
  $('#more-trains').hidden=state.tableLimit>=filtered.length;
  $('#timetable-footnote').textContent=is9?'9호선 공식 표는 동작역 출발 시각만 제공합니다. 열차별 고속터미널 도착 시각은 확인되지 않아 귀가 계획의 연결 시각으로 사용하지 않습니다.':'코레일 원본의 초 단위를 보존했습니다. 자정 이후는 ‘익일’로 표시하며 토요일은 원본의 휴일표를 사용합니다. 중간역 종착편은 제외했습니다. 임시 운행·지연은 미반영입니다.';
}
function renderBusGuide(){
  const preferred=['900','7-1','13-5','88','5','5-2','7-1A','7-2','777','310'];
  const routes=preferred.map(no=>datasets.suwon.routes.find(r=>r.routeNo===no)).filter(Boolean);
  $('#bus-route-chips').innerHTML=routes.map(r=>`<span class="bus-route-chip" title="${esc(r.direction)} 방면">${esc(r.routeNo)}</span>`).join('');
  $('#bus-route-details').innerHTML=`<summary>버스별 진행 방향·배차 보기 <span>＋</span></summary><div class="table-scroll"><table><thead><tr><th scope="col">노선</th><th scope="col">진행 방향</th><th scope="col">평일 배차 · 참고</th></tr></thead><tbody>${routes.map(r=>`<tr><td>${esc(r.routeNo)}</td><td>${esc(r.direction)} 방면</td><td>${r.headwayMinutes?.weekday?.length?esc(r.headwayMinutes.weekday.join('~'))+'분':'미확보'}${r.headwayConflict?' · 자료 차이 있음':''}</td></tr>`).join('')}</tbody></table></div><p class="muted-small">표시한 배차는 노선 단위 참고값이며 수원역 통과 시각을 뜻하지 않습니다. 310번은 공식 웹과 XLSX 자료의 배차간격에 차이가 있습니다.</p>`;
}
function renderSources(){
  const data=[
    {title:'ERICA 학교 셔틀',status:'공식 자료',text:'셔틀콕 → 한대앞역·예술인 방향을 학기 중·계절학기·방학, 평일·주말공휴일로 구분했습니다. 공식 구간 소요 시간으로 도착 예정을 계산합니다.',stamp:'2026-2 공지 첨부 확인 · 확인일 2026.11.16 · 실제 학사 기간은 직접 선택',links:[['공식 시간표 PDF',datasets.shuttle.meta.sourceUrl],['2026-2 공지',datasets.shuttle.meta.notice2026Fall]]},
    {title:'4호선·수인분당선',status:'공식 자료',text:'코레일 원본에서 한대앞 → 동작, 한대앞 → 수원의 같은 열차 출발·도착 시각을 연결했습니다. 목적역에 도달하는 편만 사용합니다.',stamp:'2026.08.22 시행 · 확인일 2026.11.16 · 평일/휴일 구분 · 실시간 미연동',links:datasets.rail.metadata.sources.map(s=>[s.name,s.url])},
    {title:'수원역 → 수원터미널 시내버스',status:'노선 확인',text:'수원역6번출구.AK플라자(03196) → 수원버스터미널(02224). 900·7-1·13-5·88·5번 등을 확인했습니다. 승강장 연결, 버스 구간 소요·통과 시각은 미확보입니다.',stamp:'경기버스정보 공식 노선·정류장 자료 · 확인일 2026.11.16 · 310번 배차 자료 간 차이 있음',links:[['경기버스정보 노선현황',datasets.suwon.sourceUrls.officialRouteList],['공식 노선경유 자료 XLSX',datasets.suwon.sourceUrls.routeStationXlsx],['수원터미널 교통안내',datasets.suwon.sourceUrls.terminal]]},
    {title:'9호선 동작역 출발표',status:'일부 확인',text:'동작역 중앙보훈병원 방면 출발 시각과 일반·급행 구분을 확인했습니다. 고속터미널역 도착 시각이 없어 동작역부터 센트럴시티 승차장까지 기본 25분으로 계산합니다.',stamp:'2026.11.16 시행 · 확인일 2026.11.16 · 출발은 분 단위 · 연결 시간 직접 입력',links:[['9호선 공식 시간표',datasets.line9.metadata.sourceUrl]]},
    {title:'충주행 시외·고속버스',status:'참고표 적용',text:'첨부된 안산·수원·센트럴시티 시간표를 기본 계산에 사용합니다. 실제 이용일은 예매처에서 확인하세요. 등록한 시각은 직접 입력한 정보로 구분합니다.',stamp:'시간표·운행·좌석 자동 연동 없음 · 미확보를 운행 없음으로 해석하지 않음',links:[['버스타고','https://www.bustago.or.kr/'],['고속버스 예매 KOBUS','https://www.kobus.co.kr/'],['시외버스 예매','https://txbus.t-money.co.kr/'],['TAGO 시외버스 API 안내','https://www.data.go.kr/data/15098541/openapi.do']]},
    {title:'도보와 개인 설정',status:'사용자 제공',text:'예술인 → 안산터미널 3분, 한대앞역 셔틀 정류장 → 열차 승강장 3분을 반영했습니다. 추가 환승 여유는 기본 설정 5분이며 수정할 수 있습니다. 다른 연결 시간은 직접 입력 전까지 계산하지 않습니다.',stamp:'추가 환승 여유는 서비스 설정값 · 직접 입력한 연결 시간은 추정값 · 전기자전거 제외',links:[]},
  ];
  $('#source-cards').innerHTML=data.map((item,i)=>`<article class="source-card"><div class="source-card-top"><h2>${esc(item.title)}</h2><span class="status-tag ${i===0||i===1?'complete':''}">${esc(item.status)}</span></div><p>${esc(item.text)}</p><p class="source-stamp">${esc(item.stamp)}</p><div class="source-links">${item.links.map(([name,url])=>`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(name)} ↗</a>`).join('')}</div></article>`).join('');
}
function openEditor(id){
  const info=routeInfo.find(r=>r.id===id);if(!info)return;
  const q=state.query;
  state.editingRoute=id;
  const manual=getManual(id,q.date);
  const automatic = referenceCoach(id, q);
  $('#dialog-title').textContent=`${info.title} 시간표 채우기`;
  $('#dialog-description').textContent=`${humanDate(q.date)} · ${info.coach}. 기본으로 첨부 참고표가 적용됩니다. 예매처에서 확인한 편을 입력하면 이 날짜의 계산에 우선 적용합니다.`;
  $('#connector-fields').innerHTML=info.connector?`<div class="connector-group"><h3>기본 환승 시간 수정</h3><div class="field"><label for="connector-minutes">${esc(info.connectorLabel)} (분)</label><input id="connector-minutes" type="number" min="1" max="360" step="1" value="${manual.connectorMinutes!==undefined?esc(manual.connectorMinutes):''}" placeholder="비워두면 기본 환승 추정값 적용"></div><p>${esc(info.connectorHelp)} 이 연결 구간 내부의 환승 여유까지 포함해서 입력해 주세요. 별도 추가 환승 여유는 충주행 버스 탑승 전에 더합니다.</p></div>`:'';
  $('#coach-trips').value=validManualTrips(manual.trips)?.map(t=>`${rawTime(t.departureSeconds)}, ${rawTime(t.arrivalSeconds)}`).join('\n')||'';
  $('#coach-source').value=manual.source||'';
  $('#load-coach-reference').textContent = id === '1' ? '건국대행 참고편 3개 불러오기' : '기본 참고편 불러오기';
  $('#coach-reference-instructions').textContent = id === '1'
    ? '첨부 자료의 2026년 10월 18일 조회분입니다. 이용일의 출발·도착 시각을 예매처에서 확인하고 입력값을 수정한 뒤 저장하세요.'
    : '운행 예시입니다. 예매처에서 실제 이용일의 운행편과 승차장을 확인하고 저장하세요.';
  $('#connector-reference').innerHTML = id === '2'
    ? `<details class="coach-reference"><summary>수원 5-2번 저녁 시간표</summary><p>수원역 승강장에서 버스 정류장까지 걷는 시간, 다음 버스 대기·탑승 시간, 하차 후 터미널 승차홈까지 걷는 시간을 더하세요.</p>${renderTransferTable(transferReferences.suwon)}</details>`
    : id === '3' ? '<p><a href="https://www.metro9.co.kr/prog/subwayTm/kor/sub01_02/list.do" target="_blank" rel="noopener noreferrer">9호선 시간표</a>에서 동작역 출발, 중앙보훈병원 방면 열차를 확인하세요.</p>' : '';
  $('#load-coach-reference').hidden = !automatic || Boolean($('#coach-trips').value);
  $('#coach-reference-instructions').hidden = $('#load-coach-reference').hidden;
  $('#booking-links').innerHTML=`<a href="https://www.bustago.or.kr/" target="_blank" rel="noopener noreferrer">버스타고 ↗</a><a href="https://txbus.t-money.co.kr/" target="_blank" rel="noopener noreferrer">시외버스 예매 ↗</a><a href="https://www.kobus.co.kr/" target="_blank" rel="noopener noreferrer">KOBUS ↗</a>`;
  $('#schedule-error').hidden=true;
  $('#schedule-dialog').showModal();
}
function rawTime(seconds){const h=Math.floor(seconds/3600),m=Math.floor(seconds%3600/60),s=seconds%60;return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}${s?':'+String(s).padStart(2,'0'):''}`;}

function saveEditor(event){
  event.preventDefault();const error=$('#schedule-error');error.hidden=true;
  try{
    const trips=parseCoachTrips($('#coach-trips').value);
    const input=$('#connector-minutes');let connectorMinutes;
    if(input&&input.value!==''){connectorMinutes=Number(input.value);if(!Number.isInteger(connectorMinutes)||connectorMinutes<1||connectorMinutes>360)throw new Error('연결 시간은 1~360분의 정수로 입력해 주세요.');}
    const value={trips,source:$('#coach-source').value.trim(),...(connectorMinutes!==undefined?{connectorMinutes}:{}),registeredAt:new Date().toISOString()};
    state.manual[`${state.query.date}:${state.editingRoute}`]=value;writeStore();
    $('#schedule-dialog').close();state.expanded.add(state.editingRoute);renderPlans();
    if(state.storageAvailable)toast('선택한 날짜에 사용할 시간표를 저장했습니다.');
  }catch(e){error.textContent=e.message;error.hidden=false;}
}
function showResults(){
  if (!renderPlans()) return;
  state.hasOpenedResults = true;
  if (location.hash === '#results') setView('results', {moveFocus:true});
  else location.hash = '#results';
}

function wireEvents(){
  $('#plan-form').addEventListener('submit', event => {
    event.preventDefault();
    showResults();
  });
  $('#depart-now').addEventListener('click', () => {
    const date = todayKorea();
    const time = new Intl.DateTimeFormat('en-GB', {
      timeZone:'Asia/Seoul', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
    }).format(new Date());
    // Preserve an explicit holiday selection when the date stays the same.
    if ($('#travel-date').value !== date) $('#day-type').value = autoDay(date);
    $('#travel-date').value = date;
    $('#ready-time').value = time;
    showResults();
  });
  $('#destination').addEventListener('change',()=>renderPlans());
  $('#travel-date').addEventListener('change',()=>{$('#day-type').value=autoDay($('#travel-date').value);renderPlans();});
  ['ready-time','deadline','period','day-type','buffer'].forEach(id=>$('#'+id).addEventListener('change',()=>renderPlans()));
  $('#data-status-button').addEventListener('click',()=>{location.hash='sources';});
  $('#route-results').addEventListener('click',e=>{
    const edit=e.target.closest('[data-edit]');if(edit){if(!$('#form-error').hidden)return;openEditor(edit.dataset.edit);return;}
    const details=e.target.closest('[data-details]');if(details){const id=details.dataset.details;state.expanded.has(id)?state.expanded.delete(id):state.expanded.add(id);details.setAttribute('aria-expanded',state.expanded.has(id));details.textContent=`상세 ${state.expanded.has(id)?'−':'+'}`;$('#details-'+id).hidden=!state.expanded.has(id);}
  });
  $$('.timetable-tabs button').forEach(button=>button.addEventListener('click',()=>{state.line=button.dataset.line;state.tableLimit=14;$$('.timetable-tabs button').forEach(b=>b.setAttribute('aria-selected',b===button));renderTimetable();}));
  ['table-day','table-after'].forEach(id=>$('#'+id).addEventListener('change',()=>{state.tableLimit=14;renderTimetable();}));
  $('#more-trains').addEventListener('click',()=>{state.tableLimit+=20;renderTimetable();});
  $('#schedule-form').addEventListener('submit',saveEditor);
  $('#load-coach-reference').addEventListener('click', () => {
    const reference = referenceCoach(state.editingRoute, state.query);
    const input = $('#coach-trips');
    if (!reference || input.value.trim()) return;
    input.value = reference.trips.map(trip => `${rawTime(trip.departureSeconds)}, ${rawTime(trip.arrivalSeconds)}`).join('\n');
    $('#coach-source').value ||= reference.source;
    input.focus?.();
    $('#load-coach-reference').hidden = true;
  });
  $('#close-dialog').addEventListener('click',()=>$('#schedule-dialog').close());
  $('#schedule-dialog').addEventListener('click',e=>{if(e.target===$('#schedule-dialog')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();}});
  $('#clear-schedule').addEventListener('click',()=>{delete state.manual[`${state.query.date}:${state.editingRoute}`];writeStore();$('#schedule-dialog').close();renderPlans();toast('직접 입력을 지우고 기본 참고값으로 계산했습니다.');});
  window.addEventListener('hashchange',()=>setView(location.hash.slice(1), {moveFocus:true}));
}
async function initialize(){
  readStore();const today=todayKorea();$('#travel-date').value=today<'2026-08-22'?'2026-11-16':today;$('#travel-date').min='2026-08-22';$('#day-type').value=autoDay($('#travel-date').value);$('#table-day').value=$('#day-type').value;
  const names=['rail','shuttle','suwon-bus','line9'];
  const values=await Promise.all(names.map(async name=>{const r=await fetch(new URL(`./data/${name}.json`,import.meta.url));if(!r.ok)throw new Error(`시간표 불러오기 실패: ${name}`);return r.json();}));
  datasets={rail:values[0],shuttle:values[1],suwon:values[2],line9:values[3]};
  wireEvents();renderBusGuide();renderSources();renderPlans();setView(location.hash.slice(1));
}
initialize().catch(error=>{console.error(error);$('#route-results').innerHTML='<div class="fatal-error">시간표를 불러오지 못했습니다. 네트워크 연결을 확인한 뒤 페이지를 새로고침해 주세요. <a href="https://www.korail.com/com/userBoard.do?mode=list&schBcid=ticketTable" target="_blank" rel="noopener noreferrer">코레일 공식 시간표 ↗</a></div>';$('#query-summary').textContent='시간표 연결을 확인해 주세요.';});
