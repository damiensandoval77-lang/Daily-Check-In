# Daily-Check-In
Standalone Daily Check-In journal app. Source files only; no journal entries.

## Automatic daily expenditure

`energy-tools.js` derives a full-day estimate from the selected day and eligible earlier journal records. It never treats the estimate as calories accrued so far. New days can use the most recent weight, with its date shown; that fallback does not create a new weigh-in.

Private journal data uses `energyMode: "auto"` and an `energyProfile` containing `age`, `heightIn`, `sex` (`male` or `female` for the Mifflin equation), `baselineFactor` (default planning assumption 1.2), and `asOf`. Store this profile only in the private journal, never in this repository. Age is the saved profile age and can be corrected in Edit entry.

The calculation is Mifflin–St Jeor resting energy × the quiet-day factor, plus estimated active exercise. Standard MET estimates subtract 1 MET; the walking equation excludes its 3.5 ml/kg/min resting component. These remain approximate individual expenditure forecasts. No scientific confidence interval is inferred from this equation.

### Workout entries

The compact **Log workout** control writes these structured inputs. Chat-based journal updates should use the same fields so the display recalculates automatically:

- Treadmill walking in `cardio`: `kind: "treadmill-walk"`, `minutes`, `speedMph`, `inclinePercent` (percent, not fraction). Model supported at 1.9–3.7 mph and 0–20% incline.
- Basketball in `cardio`: `kind: "basketball"`, `minutes`, `intensity`: `shooting`, `non-game`, `general`, `game`, or `drills`. Do not guess intensity from a vague effort description.
- One lifting session in `strengthSession`: `minutes`, `intensity`: `moderate`, `vigorous`, or `circuit`. This covers the session once, independently of its `strength` set records. Sets, reps and tonnage alone cannot estimate burn.
- A workout's `activeCalories` reading takes precedence over its model. A `grossCalories` reading requires duration and weight so standard resting expenditure can be subtracted. A generic `calories` field is intentionally not interpreted because active versus gross is ambiguous.
- Other properly sourced activities may supply `met` and `minutes`. Incomplete sessions remain visibly pending while the baseline and known activity are shown.

Every render recalculates from current inputs, never by incrementing a previous total. Every successful app save stores `tdee`, `bmr` (resting estimate), and `expenditureSnapshot` for exports. External updates must preserve `energyMode`/`energyProfile`; they can call `DailyEnergy.prepare` to refresh the cached export fields. The web display does not depend on a stale cached `tdee` in automatic mode.

Legacy entries with an existing `tdee` and no mode remain manual. `energyMode: "manual"` is also an explicit full-day override; exercise is not added to it again. Switching back to automatic is available in Edit entry.

## Sources

- [Mifflin et al., 1990](https://pubmed.ncbi.nlm.nih.gov/2305711/)
- [Compendium: conversions and walking equation](https://pacompendium.com/unite-conversions/)
- [Compendium: basketball](https://pacompendium.com/sports/)
- [Compendium: resistance exercise](https://pacompendium.com/conditioning-exercise/)

## Verification

Run `node tests/daily_checkin_energy.mjs` for synthetic calculation checks. `tests/daily_checkin_energy_browser.py` uses an isolated synthetic journal backend for browser acceptance. Never publish real journal fixtures, access codes or authentication material. Live assets may be tested with a `SITE_URL` override while private API traffic remains intercepted.

### Interrupted saves and snapshots

If a save loses its response, Daily Check-In checks the server copy of that date before you can try another write. It only confirms an ambiguous save when the entry's revision advanced and its contents match. If a different version was saved, copy your open draft before reopening the newest version. If the server acknowledged the save but couldn't return or reload the entry, another tap checks it without writing.

The private JSON download keeps the same array format. It is a last-synced snapshot, with its UTC timestamp shown next to the button and in the filename. Exporting does not write to your journal.

Run `node tests/daily_checkin_save_recovery.mjs` for the isolated save-recovery checks. The synthetic browser suite also checks draft preservation and snapshot downloads.
