import test from 'node:test';
import assert from 'node:assert/strict';
import { planRoute, planRoutes, timeToSeconds as sec, formatTime } from '../dist/planner.mjs';

// All fixtures below are synthetic test values, never application timetables.
const trip = (departure, arrival, extra = {}) => ({ departureSeconds: sec(departure), arrivalSeconds: sec(arrival), ...extra });
const schedule = (id, trips, rest = {}) => ({ id, label: id, type: 'scheduled', trips, ...rest });
const walk = (id, minutes) => ({ id, type: 'duration', mode: 'walk', durationSeconds: minutes * 60 });
const route = segments => ({ id: 'test-route', label: '시험용 경로', segments });

 test('later first boarding is preferred when the same coach arrival is reachable', () => {
  const result = planRoute(route([
    schedule('shuttle', [trip('15:50', '16:00'), trip('16:00', '16:10'), trip('16:10', '16:20')]),
    walk('terminal', 3),
    schedule('coach', [trip('16:20', '18:00')]),
  ]), { readySeconds: sec('15:45'), bufferSeconds: 300 });
  assert.equal(result.status, 'complete');
  assert.equal(result.departureSeconds, sec('16:00'));
  assert.equal(result.arrivalSeconds, sec('18:00'));
  assert.equal(result.walkingSeconds, 180);
  assert.equal(result.waitingSeconds, 900 + 420);
  assert.equal(result.elapsedSeconds, 8100);
  assert.equal(result.transferCount, 1);
});

test('a later express can beat the first available departure', () => {
  const result = planRoute(route([
    schedule('shuttle', [trip('16:00', '16:10')]),
    schedule('train', [trip('16:12', '17:00', { train: 'local' }), trip('16:15', '16:40', { train: 'express' })]),
    schedule('coach', [trip('16:50', '18:00'), trip('17:10', '18:20')]),
  ]), { readySeconds: sec('16:00'), bufferSeconds: 60 });
  assert.equal(result.arrivalSeconds, sec('18:00'));
  assert.equal(result.legs.find(leg => leg.id === 'train').trip.train, 'express');
});

test('walk and boarding margin are counted separately exactly once, equality is catchable', () => {
  const result = planRoute(route([
    schedule('shuttle', [trip('16:00', '16:10')]),
    walk('platform', 3),
    schedule('train', [trip('16:17:59', '16:40'), trip('16:18', '16:41')]),
  ]), { readySeconds: sec('16:00'), bufferSeconds: 300 });
  assert.equal(result.status, 'complete');
  assert.equal(result.legs.find(leg => leg.id === 'train').departureSeconds, sec('16:18'));
  assert.equal(result.legs.find(leg => leg.id === 'train').slackSeconds, 0);
  assert.equal(result.initialWaitSeconds, 0);
});

test('first boarding gets no automatic buffer; per-segment override can change it', () => {
  const options = { readySeconds: sec('16:00'), bufferSeconds: 300 };
  assert.equal(planRoute(route([schedule('shuttle', [trip('16:00', '16:10')])]), options).status, 'complete');
  const missed = planRoute(route([schedule('shuttle', [trip('16:00', '16:10')], { bufferSeconds: 1 })]), options);
  assert.equal(missed.reasonCode, 'no_remaining_departures');
});

test('second-level timetable times and explicit next-day times remain precise', () => {
  const result = planRoute(route([
    schedule('shuttle', [trip('23:30', '23:40')]),
    walk('platform', 3),
    schedule('train', [trip('23:43:30', '24:05:30')]),
  ]), { readySeconds: sec('23:30'), bufferSeconds: 30, deadlineSeconds: sec('24:05:30') });
  assert.equal(result.status, 'complete');
  assert.equal(result.arrivalSeconds, 86730);
  assert.equal(result.deadlineMet, true);
  assert.equal(formatTime(result.arrivalSeconds), '익일 00:05:30');
  assert.equal(formatTime(sec('24:30')), '익일 00:30');
  assert.equal(formatTime(sec('25:30'), { showDay: false }), '01:30');
});

test('missing schedules and durations are partial, not claimed to be no service', () => {
  const result = planRoute(route([
    schedule('shuttle', [trip('16:00', '16:10')]),
    { id: 'citybus', type: 'unknown', reason: '시내버스 소요 시간 확인 필요' },
    schedule('coach', undefined),
  ]), { readySeconds: sec('16:00') });
  assert.equal(result.status, 'partial');
  assert.equal(result.reasonCode, 'missing_data');
  assert.equal(result.blockingSegmentId, 'citybus');
  assert.equal(result.lastKnownArrivalSeconds, sec('16:10'));
  assert.equal(result.arrivalSeconds, null);
  assert.equal(result.missing.length, 2);
  assert.equal(result.deadlineMet, null);
  assert.equal(planRoute(route([{ id: 'walk', type: 'duration', durationSeconds: null }]), { readySeconds: 0 }).reasonCode, 'missing_duration');
  assert.equal(planRoute(route([schedule('coach', null)]), { readySeconds: 0 }).reasonCode, 'missing_timetable');
});

test('known empty timetables mean no service and future empty data stays missing', () => {
  const result = planRoute(route([schedule('coach', [])]), { readySeconds: sec('16:00') });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reasonCode, 'no_service');
  assert.equal(result.missing.length, 0);
});

test('impossible transfer is distinct from a missing timetable', () => {
  const result = planRoute(route([
    schedule('shuttle', [trip('16:00', '16:10')]),
    walk('platform', 3),
    schedule('train', [trip('16:13', '16:40')]),
  ]), { readySeconds: sec('16:00'), bufferSeconds: 1 });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reasonCode, 'no_connection');
  assert.equal(result.blockingSegmentId, 'train');
  assert.equal(result.lastKnownArrivalSeconds, sec('16:13'));
});

test('deadline result is separate from route feasibility', () => {
  const result = planRoute(route([schedule('coach', [trip('16:00', '18:00')])]), { readySeconds: sec('16:00'), deadlineSeconds: sec('17:59') });
  assert.equal(result.status, 'complete');
  assert.equal(result.deadlineMet, false);
});

test('input validation rejects invalid minutes, impossible arrival, negative duration', () => {
  assert.throws(() => sec('16:60'), RangeError);
  assert.throws(() => sec('16:00:60'), RangeError);
  assert.throws(() => sec('4pm'), TypeError);
  assert.throws(() => planRoute(route([schedule('train', [trip('23:50', '00:15')])]), { readySeconds: 0 }), RangeError);
  assert.throws(() => planRoute(route([walk('bad', -1)]), { readySeconds: 0 }), RangeError);
  assert.throws(() => planRoute(route([walk('x', 1)]), { readySeconds: -1 }), RangeError);
  assert.throws(() => planRoute(route([schedule('x', {})]), { readySeconds: 0 }), TypeError);
  assert.throws(() => planRoute(route([walk('x', 1), walk('x', 1)]), { readySeconds: 0 }), TypeError);
});

test('planning does not mutate input arrays and supports leading walking legs', () => {
  const trips = Object.freeze([Object.freeze(trip('16:20', '16:30')), Object.freeze(trip('16:10', '16:25'))]);
  const result = planRoute(route([walk('access', 3), schedule('shuttle', trips)]), { readySeconds: sec('16:00') });
  assert.equal(result.status, 'complete');
  assert.equal(result.departureSeconds, sec('16:00'));
  assert.equal(result.arrivalSeconds, sec('16:25'));
  assert.equal(trips[0].departureSeconds, sec('16:20'));
  assert.equal(result.waitingSeconds, 420);
});

test('parallel route wrapper preserves order instead of ranking different endpoints', () => {
  const routes = [route([schedule('a', [trip('16:00', '18:00')])]), route([schedule('b', [trip('16:00', '17:00')])])];
  const results = planRoutes(routes, { readySeconds: sec('16:00') });
  assert.equal(results[0].arrivalSeconds, sec('18:00'));
  assert.equal(results[1].arrivalSeconds, sec('17:00'));
});
