/**
 * Fixed-route timetable planner. All times are seconds from the service-day
 * midnight; values above 86,400 explicitly represent the following day.
 *
 * A scheduled segment has `trips`; a duration segment has `durationSeconds`;
 * an unknown segment stops calculation without manufacturing a travel time.
 * The global buffer applies before every scheduled boarding after the first.
 * A segment's own `bufferSeconds` overrides that rule, including for the first.
 */

const DAY = 86400;

function seconds(value, name = 'seconds') {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer.`);
  }
  return value;
}

export function timeToSeconds(value) {
  if (typeof value === 'number') return seconds(value, 'time');
  if (typeof value !== 'string') throw new TypeError('Time must be HH:MM[:SS] or seconds.');
  const match = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) throw new TypeError('Time must use HH:MM or HH:MM:SS.');
  const [, h, m, s = '0'] = match;
  if (+m > 59 || +s > 59) throw new RangeError('Minutes and seconds must be between 00 and 59.');
  return seconds(+h * 3600 + +m * 60 + +s, 'time');
}

export function formatTime(value, { showSeconds = 'auto', showDay = true } = {}) {
  if (value === null || value === undefined) return '—';
  seconds(value, 'time');
  const day = Math.floor(value / DAY);
  const h = Math.floor((value % DAY) / 3600);
  const m = Math.floor((value % 3600) / 60);
  const s = value % 60;
  const pad = n => String(n).padStart(2, '0');
  const prefix = showDay && day ? (day === 1 ? '익일 ' : `+${day}일 `) : '';
  return `${prefix}${pad(h)}:${pad(m)}${showSeconds === true || (showSeconds === 'auto' && s) ? `:${pad(s)}` : ''}`;
}

function normalizeRoute(route) {
  if (!route || typeof route !== 'object' || !Array.isArray(route.segments) || !route.segments.length) {
    throw new TypeError('A route must contain at least one segment.');
  }
  const identifiers = new Set();
  return route.segments.map((segment, index) => {
    if (!segment || !['scheduled', 'duration', 'unknown'].includes(segment.type)) {
      throw new TypeError(`Segment ${index} has an unsupported type.`);
    }
    const id = segment.id ?? `segment-${index}`;
    if (identifiers.has(id)) throw new TypeError(`Duplicate segment id: ${id}`);
    identifiers.add(id);
    const result = { ...segment, id, label: segment.label ?? id };
    if (segment.bufferSeconds !== undefined) seconds(segment.bufferSeconds, `${id}.bufferSeconds`);
    if (segment.type === 'duration' && segment.durationSeconds !== null && segment.durationSeconds !== undefined) {
      seconds(segment.durationSeconds, `${id}.durationSeconds`);
    }
    if (segment.type === 'scheduled' && segment.trips !== null && segment.trips !== undefined) {
      if (!Array.isArray(segment.trips)) throw new TypeError(`${id}.trips must be an array.`);
      result.trips = segment.trips.map((trip, tripIndex) => {
        if (!trip || typeof trip !== 'object') throw new TypeError(`${id}.trips[${tripIndex}] must be an object.`);
        seconds(trip.departureSeconds, `${id}.trips[${tripIndex}].departureSeconds`);
        seconds(trip.arrivalSeconds, `${id}.trips[${tripIndex}].arrivalSeconds`);
        if (trip.arrivalSeconds < trip.departureSeconds) {
          throw new RangeError(`${id}.trips[${tripIndex}] arrives before departure. Use 24:00+ for a next-day arrival.`);
        }
        return { ...trip };
      }).sort((a, b) => a.departureSeconds - b.departureSeconds || a.arrivalSeconds - b.arrivalSeconds);
    }
    return result;
  });
}

function missingFor(segment) {
  if (segment.type === 'unknown') {
    return { segmentId: segment.id, label: segment.label, code: 'missing_data', reason: segment.reason ?? '구간 정보 확인이 필요합니다.' };
  }
  if (segment.type === 'scheduled' && segment.trips == null) {
    return { segmentId: segment.id, label: segment.label, code: 'missing_timetable', reason: segment.reason ?? '운행 시간표 확인이 필요합니다.' };
  }
  if (segment.type === 'duration' && segment.durationSeconds == null) {
    return { segmentId: segment.id, label: segment.label, code: 'missing_duration', reason: segment.reason ?? '이동 시간 입력이 필요합니다.' };
  }
  return null;
}

function legBase(segment) {
  const { trips, durationSeconds, ...attributes } = segment;
  return { ...attributes, segmentId: segment.id };
}

function makeResult(route, options, state, status, failure = null) {
  const { legs, cursor, actualDeparture, completedSegments, missing } = state;
  const scheduled = legs.filter(leg => leg.type === 'scheduled');
  const initialWaitSeconds = actualDeparture === null ? 0 : Math.max(0, actualDeparture - options.readySeconds);
  const arrivalSeconds = status === 'complete' ? cursor : null;
  const vehicleLegs = legs.filter(leg => leg.type === 'scheduled' || leg.countsAsBoarding === true);
  return {
    id: route.id,
    label: route.label,
    status,
    reasonCode: failure?.code ?? null,
    reason: failure?.reason ?? null,
    blockingSegmentId: failure?.segmentId ?? null,
    completedSegments,
    legs,
    missing,
    departureSeconds: actualDeparture,
    arrivalSeconds,
    lastKnownArrivalSeconds: cursor,
    readySeconds: options.readySeconds,
    initialWaitSeconds,
    elapsedSeconds: arrivalSeconds === null ? null : arrivalSeconds - options.readySeconds,
    journeySeconds: arrivalSeconds === null || actualDeparture === null ? null : arrivalSeconds - actualDeparture,
    waitingSeconds: initialWaitSeconds + legs.filter(leg => leg.type === 'wait').reduce((sum, leg) => sum + leg.durationSeconds, 0),
    inVehicleSeconds: scheduled.reduce((sum, leg) => sum + leg.durationSeconds, 0),
    walkingSeconds: legs.filter(leg => leg.type === 'duration' && (leg.mode === 'walk' || leg.walk === true)).reduce((sum, leg) => sum + leg.durationSeconds, 0),
    transferCount: Math.max(0, vehicleLegs.length - 1),
    deadlineSeconds: options.deadlineSeconds,
    deadlineMet: arrivalSeconds !== null && options.deadlineSeconds !== null ? arrivalSeconds <= options.deadlineSeconds : null,
  };
}

function simulate(route, segments, options, firstTrip) {
  const state = { legs: [], cursor: options.readySeconds, actualDeparture: null, completedSegments: 0, missing: segments.map(missingFor).filter(Boolean) };
  let boardings = 0;
  for (const segment of segments) {
    const missing = missingFor(segment);
    if (missing) return makeResult(route, options, state, 'partial', missing);
    if (segment.type === 'duration') {
      state.actualDeparture ??= state.cursor;
      state.legs.push({ ...legBase(segment), departureSeconds: state.cursor, arrivalSeconds: state.cursor + segment.durationSeconds, durationSeconds: segment.durationSeconds });
      state.cursor += segment.durationSeconds;
      state.completedSegments++;
      continue;
    }
    const boardingBuffer = segment.bufferSeconds ?? (boardings ? options.bufferSeconds : 0);
    const earliestBoarding = state.cursor + boardingBuffer;
    let trip;
    if (!boardings && firstTrip) {
      if (firstTrip.departureSeconds >= earliestBoarding) trip = firstTrip;
    } else {
      // Earliest arrival dominates for a fixed onward route. Choosing the first
      // departure would be wrong when a later express overtakes a local train.
      trip = segment.trips.filter(t => t.departureSeconds >= earliestBoarding)
        .sort((a, b) => a.arrivalSeconds - b.arrivalSeconds || b.departureSeconds - a.departureSeconds)[0];
    }
    if (!trip) {
      const code = !segment.trips.length ? 'no_service' : boardings ? 'no_connection' : 'no_remaining_departures';
      const reason = code === 'no_service' ? '확인한 시간표에 운행편이 없습니다.'
        : code === 'no_connection' ? '이동 시간과 환승 여유를 확보할 수 있는 다음 편이 없습니다.'
          : '출발 가능 시각 이후에 확인된 운행편이 없습니다.';
      return makeResult(route, options, state, 'unavailable', { code, reason, segmentId: segment.id });
    }
    const waitingSeconds = trip.departureSeconds - state.cursor;
    if (state.actualDeparture !== null && waitingSeconds) {
      state.legs.push({ id: `wait:${segment.id}`, segmentId: `wait:${segment.id}`, type: 'wait', label: '다음 교통편 대기', forSegmentId: segment.id, at: segment.from ?? segment.label, departureSeconds: state.cursor, arrivalSeconds: trip.departureSeconds, durationSeconds: waitingSeconds, bufferSeconds: boardingBuffer, slackSeconds: waitingSeconds - boardingBuffer });
    }
    state.actualDeparture ??= trip.departureSeconds;
    state.legs.push({ ...legBase(segment), trip, departureSeconds: trip.departureSeconds, arrivalSeconds: trip.arrivalSeconds, durationSeconds: trip.arrivalSeconds - trip.departureSeconds, waitingSeconds, bufferSeconds: boardingBuffer, slackSeconds: waitingSeconds - boardingBuffer });
    state.cursor = trip.arrivalSeconds;
    state.completedSegments++;
    boardings++;
  }
  return makeResult(route, options, state, 'complete');
}

/**
 * Find the earliest arrival on one fixed route. Ties prefer the latest school
 * departure. All applicable first-boardings are considered, so a late shuttle
 * that catches the same coach does not force unnecessary early departure.
 *
 * Returns complete, partial (missing data), or unavailable (known timetable
 * does not permit travel). An empty trip list is distinct from an absent list.
 */
export function planRoute(route, { readySeconds, bufferSeconds = 0, deadlineSeconds = null } = {}) {
  seconds(readySeconds, 'readySeconds');
  seconds(bufferSeconds, 'bufferSeconds');
  if (deadlineSeconds !== null) seconds(deadlineSeconds, 'deadlineSeconds');
  const segments = normalizeRoute(route);
  const options = { readySeconds, bufferSeconds, deadlineSeconds };
  const firstScheduled = segments.find(segment => segment.type === 'scheduled');
  const candidates = firstScheduled?.trips?.length ? firstScheduled.trips : [null];
  const results = candidates.map(trip => simulate(route, segments, options, trip));
  const complete = results.filter(result => result.status === 'complete').sort((a, b) => a.arrivalSeconds - b.arrivalSeconds || b.departureSeconds - a.departureSeconds);
  if (complete.length) return complete[0];
  const partial = results.filter(result => result.status === 'partial').sort((a, b) => b.completedSegments - a.completedSegments || a.lastKnownArrivalSeconds - b.lastKnownArrivalSeconds || (b.departureSeconds ?? -1) - (a.departureSeconds ?? -1));
  if (partial.length) return partial[0];
  return results.sort((a, b) => b.completedSegments - a.completedSegments || a.lastKnownArrivalSeconds - b.lastKnownArrivalSeconds)[0];
}

/** Compare routes only when their destinations are meaningfully comparable. */
export function planRoutes(routes, options) {
  if (!Array.isArray(routes)) throw new TypeError('routes must be an array.');
  return routes.map(route => planRoute(route, options));
}
