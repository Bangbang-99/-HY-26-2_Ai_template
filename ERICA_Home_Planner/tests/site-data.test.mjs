import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { routeInfo, buildRoute, parseCoachTrips, validManualTrips } from '../dist/connections.mjs';
import { planRoute, timeToSeconds } from '../dist/planner.mjs';

const read = name => JSON.parse(readFileSync(new URL(`../dist/data/${name}.json`, import.meta.url)));
const datasets = { rail:read('rail'), shuttle:read('shuttle'), suwon:read('suwon-bus'), line9:read('line9') };
const query = { date:'2026-11-16', day:'weekday', period:'semester', readySeconds:timeToSeconds('16:00'), bufferSeconds:300, deadlineSeconds:null };

test('shipped rail data retains source dates, seconds and matched train ordering',()=>{
  assert.equal(datasets.rail.metadata.effectiveFrom,'2026-08-22');
  assert.equal(datasets.rail.segments.suin.weekday.length,53);
  assert.equal(datasets.rail.segments.line4.weekday.length,123);
  for(const segment of Object.values(datasets.rail.segments)){
    assert.match(segment.sourceUrl,/^https:\/\/www\.korail\.com\//);
    for(const day of ['weekday','saturday','holiday']){
      const trips=segment[day];
      assert.ok(trips.some(t=>t.departureSeconds%60!==0),'source second precision preserved');
      for(let i=0;i<trips.length;i++){
        const trip=trips[i];
        assert.equal(timeToSeconds(trip.departure),trip.departureSeconds);
        assert.equal(timeToSeconds(trip.arrival),trip.arrivalSeconds);
        assert.ok(trip.arrivalSeconds>trip.departureSeconds);
        if(i)assert.ok(trip.departureSeconds>=trips[i-1].departureSeconds);
      }
    }
  }
});

test('user supplied 3-minute walks and endpoint scope are preserved',()=>{
  for(const info of routeInfo){
    const route=buildRoute(info,query,datasets);
    const walks=route.segments.filter(s=>s.mode==='walk');
    assert.equal(walks.length,1);
    assert.equal(walks[0].durationSeconds,180);
    assert.ok(!route.segments.some(s=>/자전거|bicycle|bike/.test(s.mode+' '+s.label)));
    assert.equal(route.segments.at(-1).to,info.endpoint);
  }
  assert.equal(routeInfo[0].destination,'konkuk');
  assert.equal(routeInfo[1].destination,'terminal');
});

test('calendar selection uses the correct shuttle branch and never synthesizes trips',()=>{
  for(const period of ['semester','session','vacation']){
    for(const day of ['weekday','saturday','holiday']){
      const q={...query,period,day};
      const route=buildRoute(routeInfo[0],q,datasets);
      const expected=datasets.shuttle.periods[period][day==='weekday'?'weekday':'weekendHoliday'].arts;
      assert.equal(route.segments[0].trips.length,expected.length);
      for(let i=0;i<expected.length;i++)assert.equal(route.segments[0].trips[i].departureSeconds,expected[i].departureMinutes*60);
    }
  }
});

test('missing coach and connection data produce partial plans with real local arrivals',()=>{
  for(const info of routeInfo){
    const plan=planRoute(buildRoute(info,query,datasets),query);
    assert.equal(plan.status,'partial');
    assert.equal(plan.arrivalSeconds,null);
    assert.ok(plan.lastKnownArrivalSeconds>query.readySeconds);
    assert.ok(plan.legs.some(l=>l.type==='scheduled'));
    assert.ok(plan.missing.some(m=>m.segmentId==='coach'));
    if(info.id!=='1')assert.ok(plan.missing.some(m=>m.segmentId==='connector'));
  }
});

test('explicit test-only coach fixture enables full calculation without entering production data',()=>{
  // Synthetic times are used solely as test fixtures and never shipped in data/.
  const manual={connectorMinutes:40,source:'TEST FIXTURE',trips:parseCoachTrips('20:00, 22:00')};
  for(const info of routeInfo){
    const plan=planRoute(buildRoute(info,query,datasets,manual),{...query,deadlineSeconds:timeToSeconds('21:00')});
    assert.equal(plan.status,'complete');
    assert.equal(plan.arrivalSeconds,timeToSeconds('22:00'));
    assert.equal(plan.deadlineMet,false);
    const coach=plan.legs.find(l=>l.segmentId==='coach'&&l.type==='scheduled');
    assert.equal(coach.provenance,'user_schedule');
    assert.ok(coach.slackSeconds>=0);
  }
});

test('manual parser rejects invalid or reversed times and preserves next-day arrival',()=>{
  assert.throws(()=>parseCoachTrips('17:99, 20:00'));
  assert.throws(()=>parseCoachTrips('17:00, 16:00'));
  assert.throws(()=>parseCoachTrips('24:00, 26:00'));
  assert.throws(()=>parseCoachTrips('<script>, 19:00'));
  assert.equal(parseCoachTrips('23:00, 25:00')[0].arrivalSeconds,90000);
  assert.equal(parseCoachTrips(''),null);
  assert.equal(validManualTrips([{departureSeconds:2,arrivalSeconds:1}]),null);
});

test('9-line departures with unknown arrivals cannot silently become complete train trips',()=>{
  assert.equal(datasets.line9.metadata.effectiveFrom,'2026-11-16');
  assert.ok(datasets.line9.segments.line9.weekday.length>0);
  assert.ok(datasets.line9.segments.line9.weekday.every(t=>t.arrival===null&&t.train===null));
  const route=buildRoute(routeInfo[2],query,datasets);
  assert.equal(route.segments.find(s=>s.id==='connector').durationSeconds,null);
  assert.ok(!route.segments.some(s=>s.type==='scheduled'&&s.id==='line9'));
});

test('Suwon buses share verified boarding/alighting order without fabricated runtime',()=>{
  assert.equal(datasets.suwon.boarding.mobileNo,'03196');
  assert.equal(datasets.suwon.alighting.mobileNo,'02224');
  for(const bus of datasets.suwon.routes){
    assert.ok(bus.alightingOrder>bus.boardingOrder);
    assert.equal(bus.stops[0].stationId,datasets.suwon.boarding.stationId);
    assert.equal(bus.stops.at(-1).stationId,datasets.suwon.alighting.stationId);
    assert.equal(bus.departureTimes,null);
    assert.equal(bus.rideMinutes,null);
  }
});

test('static entry point and module asset references exist',()=>{
  const base=new URL('../dist/',import.meta.url);
  const html=readFileSync(new URL('index.html',base),'utf8');
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(ids.length,new Set(ids).size);
  for(const name of ['app.mjs','planner.mjs','connections.mjs','style.css','favicon.svg'])assert.ok(existsSync(new URL(name,base)));
  const app=readFileSync(new URL('app.mjs',base),'utf8');
  for(const [,id] of app.matchAll(/\$\('#([a-z][a-z\d-]*)'\)/g))assert.ok(ids.includes(id)||app.includes(`id="${id}"`),`missing HTML id ${id}`);
});
