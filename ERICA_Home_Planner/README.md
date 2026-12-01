# 집으로 · ERICA 귀가 플래너

Buildless static website. Hosting identity is retained in `.openai/hosting.json`.

- `dist/data/`: source-attributed official timetables and verified bus-route data, checked 2026-11-16.
- `dist/connections.mjs`: fixed route templates, source adapters, manual timetable validation.
- `dist/planner.mjs`: deterministic, second-precision connection calculation.
- `dist/app.mjs`: accessible form interactions, route comparison, timetable browsing, date-scoped browser-local entries.

Run `node --test tests/*.test.mjs` for calculation, data integration and application behavior checks. Tests use synthetic coach fixtures only in `tests/`; the deployed datasets contain no invented coach schedules.

Not all transport data is available. Missing coach times and connection durations remain explicitly incomplete until manually entered. Local-bus headways never become point departure times. Route 1 ends at the Konkuk University stop; routes 2 and 3 end at Chungju Terminal. Cycling and the final trip home are excluded.

Standard timetables are not realtime and do not establish seats or date-specific operating exceptions. Refer to the in-app data guide for URLs and limitations.
