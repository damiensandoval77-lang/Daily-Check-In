"""Daily Check-In automatic expenditure acceptance with a wholly synthetic private API.

Run after `python -m playwright install chromium`:
    python tests/daily_checkin_energy_browser.py
Set SITE_URL to the deployed standalone app URL to verify published assets.
All journal requests are intercepted. No real account, key, or private write is used.
Optional CHECKIN_BROWSERS=chromium,webkit exercises both installed engines.
"""

from __future__ import annotations

import copy
import functools
import json
import os
from pathlib import Path
import re
import threading
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "audit-results" / "daily-checkin-energy"
TODAY = "2026-05-14"
YESTERDAY = "2026-05-13"
NOW = datetime(2026, 5, 14, 16, 0, tzinfo=timezone.utc)
DEVICE_CODE = "SyntheticJournalFixtureOnly12345"
assert len(DEVICE_CODE) == 32


def food(name, calories, protein, carbs, fat):
    return {"name": name, "calories": calories, "protein": protein,
            "carbs": carbs, "fat": fat, "source": "Synthetic test label"}


def exercise(sets, reps, weight, equipment="fixture-station-a"):
    return {"name": "Example cable row", "equipment": equipment,
            "sets": sets, "reps": reps, "weight": weight, "multiplier": 1}


def fixtures():
    base = {"calorieGoal": 2300, "proteinGoal": 140,
            "cardio": [], "sources": [], "ratings": []}
    return [
        {"entry_date": TODAY, "updated_at": "2026-05-14T15:00:00Z", "data": {
            **copy.deepcopy(base), "weight": 180, "status": "In progress",
            "energyMode": "auto", "energyProfile": {"sex": "male", "age": 30,
                "heightIn": 70, "baselineFactor": 1.2, "asOf": TODAY},
            "meals": [food("Example protein — two portions", 200, 40, 0, 4),
                      food("Example grain — one serving", 300, 6, 60, 2),
                      food("Example vegetables — whole package", 120, 4, 20, 1)],
            "strength": [],
            "notes": "Synthetic current-day fixture.",
        }},
        {"entry_date": YESTERDAY, "updated_at": "2026-05-13T20:00:00Z", "data": {
            **copy.deepcopy(base), "weight": 181, "status": "Saved", "tdee": 2600,
            "meals": [food("Example previous supper", 2100, 135, 230, 70)],
            "strength": [exercise(2, 10, 50), exercise(2, 6, 65),
                         exercise(2, 8, 999, "fixture-station-b")],
            "notes": "Synthetic prior-day fixture.",
        }},
        {"entry_date": "2026-05-15", "updated_at": "2026-05-15T10:00:00Z", "data": {
            **copy.deepcopy(base), "weight": 178, "status": "Saved", "tdee": 2500, "meals": [],
            "strength": [exercise(2, 10, 888)],
        }},
    ]


class JournalAPI:
    def __init__(self, origin):
        self.origin = origin
        self.records = fixtures()
        self.saves = []
        self.lists = 0
        self.sequence = 0
        self.fail_lists = False
        self.fail_next_save = False
        self.save_attempts = 0
        self.save_fault = None
        self.errors = []

    def row(self, date=TODAY):
        return next(row for row in self.records if row["entry_date"] == date)

    def stamp(self):
        self.sequence += 1
        return f"2026-05-14T16:{self.sequence // 60:02}:{self.sequence % 60:02}Z"

    def change(self, **fields):
        self.row()["data"].update(copy.deepcopy(fields))
        self.row()["updated_at"] = self.stamp()

    def route(self, route):
        request = route.request
        url = urlsplit(request.url)
        if url.path.endswith("/functions/v1/daily-checkin-personal"):
            headers = {"access-control-allow-origin": "*",
                       "access-control-allow-headers": "apikey, content-type, x-journal-code",
                       "access-control-allow-methods": "POST, OPTIONS"}
            if request.method == "OPTIONS":
                route.fulfill(status=204, headers=headers)
                return
            try:
                body = request.post_data_json
                assert request.method == "POST"
                assert request.headers.get("x-journal-code") == DEVICE_CODE
                if body["action"] == "list":
                    self.lists += 1
                    result = copy.deepcopy(self.records)
                    status = 503 if self.fail_lists else 200
                    if self.fail_lists:
                        result = {"message": "Synthetic network interruption"}
                elif body["action"] == "save":
                    self.save_attempts += 1
                    fault, self.save_fault = self.save_fault, None
                    if fault == "abort-before-commit":
                        route.abort()
                        return
                    date = body["date"]
                    current = next((r for r in self.records if r["entry_date"] == date), None)
                    expected = body.get("expected_updated_at")
                    stale = "expected_updated_at" in body and expected != (current or {}).get("updated_at")
                    if self.fail_next_save or stale:
                        self.fail_next_save = False
                        result, status = {"message": "This day changed elsewhere. Refresh and try again."}, 409
                    else:
                        entry = {"entry_date": date, "data": copy.deepcopy(body["data"]),
                                 "updated_at": self.stamp()}
                        if current:
                            self.records[self.records.index(current)] = entry
                        else:
                            self.records.insert(0, entry)
                        self.saves.append(copy.deepcopy(body))
                        result, status = {"saved": True, "entry": copy.deepcopy(entry)}, 200
                        if fault in {"abort-after-commit", "abort-after-commit-offline"}:
                            self.fail_lists = fault == "abort-after-commit-offline"
                            route.abort()
                            return
                        if fault == "ack-without-row":
                            self.fail_lists = True
                            result = {"saved": True}
                else:
                    raise AssertionError("Unexpected synthetic API action")
                route.fulfill(status=status, content_type="application/json",
                              headers=headers, body=json.dumps(result))
            except Exception as exc:
                self.errors.append(str(exc))
                route.abort()
            return
        if (url.scheme, url.netloc) == self.origin:
            route.continue_()
        else:
            # No unexpected external service is reachable through this harness.
            self.errors.append(f"Unexpected request blocked: {url.scheme}://{url.netloc}{url.path}")
            route.abort()


def no_overflow(page):
    measurements = page.evaluate("""() => ({
        viewport: innerWidth,
        page: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        dialogs: [...document.querySelectorAll('dialog[open]')].map(x => {
            const r=x.getBoundingClientRect(); return {left:r.left,right:r.right};
        })
    })""")
    assert measurements["page"] <= measurements["viewport"] + 1, measurements
    assert measurements["body"] <= measurements["viewport"] + 1, measurements
    for dialog in measurements["dialogs"]:
        assert dialog["left"] >= -1 and dialog["right"] <= measurements["viewport"] + 1, measurements


def refresh(page):
    page.evaluate("async () => { await refreshProgress(); }")


def new_page(browser, base, width):
    context = browser.new_context(viewport={"width": width, "height": 844},
                                  is_mobile=True, has_touch=True, service_workers="block")
    parsed = urlsplit(base)
    api = JournalAPI((parsed.scheme, parsed.netloc))
    context.route("**/*", api.route)
    context.add_init_script(
        "localStorage.setItem('daily-check-in:private-device:v1', " + json.dumps(DEVICE_CODE) + ");")
    page = context.new_page()
    page.clock.install(time=NOW)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base, wait_until="domcontentloaded")
    expect(page.get_by_text("Daily overview", exact=True)).to_be_visible()
    return context, page, api, errors




def expected_baseline(weight=180):
    return round((10 * weight * 0.45359237 + 6.25 * 70 * 2.54 - 5 * 30 + 5) * 1.2)


def fill_field(locator, value):
    # Tap the field before entering text, matching a mobile user's focus path.
    locator.click()
    locator.fill(value)
    expect(locator).to_have_value(value)


def displayed_burn(page):
    return page.evaluate("metrics(day()).burn")


def expect_burn(page, value):
    assert displayed_burn(page) == value, (displayed_burn(page), value, page.evaluate("({data:day(),energy:energyFor(day())})"))
    # The same number must be visible, not only stored in an internal model.
    if value is not None:
        expect(page.locator(".dashgrid").first).to_contain_text(f"{value:,}")


def change_day(page, date):
    page.locator("#date").fill(date)
    page.locator("#date").dispatch_event("change")


def run_acceptance(browser, base, engine, width):
    context, page, api, errors = new_page(browser, base, width)
    passed = []
    try:
        expect_burn(page, expected_baseline())
        expect(page.locator(".dashgrid").first).to_contain_text("Full-day")
        assert api.saves == [], "Opening a journal must not create a false weigh-in or write"
        no_overflow(page)
        passed.append("full-day baseline appears immediately from fictional current weight")

        # Exercise the user-facing form as well as external chat-style updates.
        page.locator("#add-workout").click()
        expect(page.locator("#workout-panel")).to_be_visible()
        form = page.locator("#workout-form")
        page.bring_to_front()
        fill_field(form.locator('[name="minutes"]'), "60")
        fill_field(form.locator('[name="speedMph"]'), "3")
        fill_field(form.locator('[name="inclinePercent"]'), "3")
        no_overflow(page)
        page.screenshot(path=str(OUT / f"{engine}-{width}-workout.png"), full_page=False)
        form.get_by_role("button", name="Save workout", exact=True).click()
        expect(page.locator("#workout-panel")).to_have_count(0)
        expect_burn(page, 2443)
        assert len(api.saves) == 1 and len(api.row()["data"]["cardio"]) == 1
        energy_detail = page.locator('[data-view-detail="energy"]')
        energy_detail.locator("summary").first.click()
        page.locator('[data-edit-workout="0"]').click()
        fill_field(page.locator('#workout-form [name="minutes"]'), "30")
        page.locator("#workout-form").get_by_role("button", name="Save workout", exact=True).click()
        expect(page.locator("#workout-panel")).to_have_count(0)
        expect_burn(page, 2291)
        assert len(api.saves) == 2 and len(api.row()["data"]["cardio"]) == 1
        passed.append("workout form adds one session; editing replaces its previous estimate")

        page.locator('[data-edit-workout="0"]').click()
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator("#remove-workout").click()
        expect(page.locator("#workout-panel")).to_have_count(0)
        expect_burn(page, expected_baseline())
        assert len(api.saves) == 3 and len(api.row()["data"]["cardio"]) == 0
        passed.append("removing a session removes its contribution exactly once")

        before = copy.deepcopy(api.row()["data"])
        api.fail_next_save = True
        page.locator("#add-workout").click()
        form = page.locator("#workout-form")
        form.locator('[name="kind"]').select_option("active")
        fill_field(form.locator('[name="activeCalories"]'), "200")
        form.get_by_role("button", name="Save workout", exact=True).click()
        expect(page.locator("#workout-error")).to_contain_text(re.compile("changed|refresh", re.I))
        assert api.row()["data"] == before and len(api.saves) == 3
        page.locator("#cancel-workout").click()
        passed.append("a rejected workout save preserves existing data and the displayed estimate")

        api.change(cardio=[{"name": "Example incline walk", "kind": "treadmill-walk",
                           "minutes": 60, "speedMph": 3, "inclinePercent": 3}])
        refresh(page)
        expected = round((10 * 180 * .45359237 + 6.25 * 70 * 2.54 - 5 * 30 + 5) * 1.2
                         + (.1 * 3 * 26.8224 + 1.8 * 3 * 26.8224 * .03)
                         * 180 * .45359237 / 200 * 60)
        expect_burn(page, expected)
        for _ in range(3):
            refresh(page)
        expect_burn(page, expected)
        passed.append("treadmill refresh adds net activity once without resting double count")

        api.change(cardio=[{"name": "Example active-calorie session", "kind": "basketball",
                           "minutes": 30, "intensity": "non-game", "activeCalories": 250}])
        refresh(page)
        expect_burn(page, expected_baseline() + 250)
        passed.append("explicit active workout calories replace its formula estimate once")

        api.change(cardio=[{"name": "Example workout with missing duration", "kind": "basketball",
                           "intensity": "game"}])
        refresh(page)
        expect_burn(page, expected_baseline())
        expect(page.locator("#app")).to_contain_text(re.compile("pending|duration|missing", re.I))
        passed.append("workout with missing duration remains pending instead of guessed")

        api.change(cardio=[], strength=[exercise(2, 10, 55), exercise(2, 6, 70)])
        refresh(page)
        expect_burn(page, expected_baseline())
        expect(page.locator("#app")).to_contain_text(re.compile("pending|duration|missing", re.I))
        passed.append("lifting sets and tonnage alone do not invent calorie expenditure")

        api.change(strengthSession={"minutes": 30, "intensity": "moderate"})
        refresh(page)
        assert displayed_burn(page) > expected_baseline(), "Known lifting duration should add activity"
        lifting_burn = displayed_burn(page)
        api.change(meals=[food("Example changed food", 850, 50, 80, 20)],
                   nutritionEditedAt="2026-05-14T16:10:00Z",
                   nutritionReviewSnapshot="[]")
        refresh(page)
        expect_burn(page, lifting_burn)
        expect(page.locator(".dashgrid").first).to_contain_text("850")
        page.locator('[data-tab="Science"]').click()
        expect(page.locator("#app")).to_contain_text(f"{lifting_burn:,}")
        expect(page.locator("#app")).to_contain_text("850")
        no_overflow(page)
        page.locator('[data-tab="Today"]').click()
        passed.append("food and workout changes update science while preserving workout burn")

        # A save through the normal editor must persist the automatic result,
        # and a later refreshed workout must ignore that cached result.
        saves_before_weight = len(api.saves)
        page.locator("#edit").click()
        form = page.locator("#editor")
        fill_field(form.locator('[name="weight"]'), "182")
        form.get_by_role("button", name="Save entry", exact=True).click()
        expect(page.locator("#editor")).to_have_count(0)
        assert len(api.saves) == saves_before_weight + 1, api.errors
        assert api.row()["data"]["weight"] == 182
        assert api.row()["data"].get("energyMode") == "auto"
        persisted = api.row()["data"].get("tdee")
        assert persisted == displayed_burn(page), (persisted, displayed_burn(page))
        api.change(strength=[], strengthSession=None, cardio=[])
        refresh(page)
        expect_burn(page, expected_baseline(182))
        page.reload(wait_until="domcontentloaded")
        expect(page.get_by_text("Daily overview", exact=True)).to_be_visible()
        expect_burn(page, expected_baseline(182))
        passed.append("weight editor persists automatic mode; refreshed data supersedes cached estimate")

        change_day(page, YESTERDAY)
        expect_burn(page, 2600)
        expect(page.locator("#app")).to_contain_text(re.compile("manual|saved estimate", re.I))
        no_overflow(page)
        change_day(page, TODAY)
        passed.append("existing historical manual daily estimates are preserved")

        # New local day rolls forward naturally, using the prior confirmed weight
        # without recording it as a new measurement or importing old workouts.
        api.records = [row for row in api.records if row["entry_date"] <= TODAY]
        page.clock.set_system_time(datetime(2026, 5, 15, 16, 0, tzinfo=timezone.utc))
        refresh(page)
        expect(page.locator("#date")).to_have_value("2026-05-15")
        expect_burn(page, expected_baseline(182))
        assert page.evaluate("day().weight == null")
        expect(page.locator("#app")).to_contain_text(re.compile("last|latest|recent", re.I))
        assert len(api.saves) == saves_before_weight + 1, "Rollover must not manufacture an entry"
        passed.append("new day uses latest known weight but does not invent a weigh-in or reuse exercise")

        page.screenshot(path=str(OUT / f"{engine}-{width}-today.png"), full_page=True)
        api.records = []
        refresh(page)
        expect_burn(page, None)
        no_overflow(page)
        passed.append("missing profile and weight stay unknown instead of fabricating a baseline")

        assert not errors, errors
        assert not api.errors, api.errors
        return {"engine": engine, "width": width, "passed": passed,
                "mocked_saves": len(api.saves), "mocked_lists": api.lists}
    finally:
        context.close()


def run_save_recovery(browser, base, width):
    modes = ("normal", "abort-after-commit", "ack-without-row",
             "abort-before-commit", "conflict")
    for mode in modes:
        context, page, api, errors = new_page(browser, base, width)
        try:
            if mode == "conflict":
                api.change(notes="Another device saved this")
            elif mode != "normal":
                api.save_fault = mode
            page.locator("#edit").click()
            form = page.locator("#editor")
            notes = form.locator('[name="notes"]')
            notes.fill("My synthetic draft")
            save = form.get_by_role("button", name="Save entry", exact=True)
            save.click()
            if mode in {"normal", "abort-after-commit"}:
                expect(form).to_have_count(0)
                assert api.save_attempts == 1 and len(api.saves) == 1, mode
            elif mode == "ack-without-row":
                expect(page.locator("#error")).to_contain_text("Saved, but this device")
                expect(notes).to_have_value("My synthetic draft")
                # A failed manual verification must be read-only.
                save.click()
                expect(page.locator("#error")).to_contain_text("hasn't verified")
                assert api.save_attempts == 1
                api.fail_lists = False
                save.click()
                expect(form).to_have_count(0)
                assert api.save_attempts == 1 and len(api.saves) == 1
            elif mode == "abort-before-commit":
                expect(page.locator("#error")).to_contain_text("couldn't find your save")
                expect(notes).to_have_value("My synthetic draft")
                assert api.save_attempts == 1 and not api.saves
                save.click()
                expect(form).to_have_count(0)
                assert api.save_attempts == 2 and len(api.saves) == 1
            else:
                expect(page.locator("#error")).to_contain_text("A different version was saved.")
                expect(notes).to_have_value("My synthetic draft")
                assert api.row()["data"]["notes"] == "Another device saved this"
                save.click()
                expect(page.locator("#error")).to_contain_text("This entry changed.")
                assert api.save_attempts == 1 and not api.saves
                page.locator("#cancel").click()
            page.locator('[data-tab="Journal"]').click()
            expect(page.locator("#snapshot-time")).to_contain_text("Full journal checked")
            expect(page.locator("#snapshot-time")).to_contain_text("may not include newer saves")
            attempts = api.save_attempts
            with page.expect_download() as event:
                page.locator("#export").click()
            download = event.value
            assert download.suggested_filename.startswith("daily-check-in-snapshot-full-check-")
            exported = json.loads(download.path().read_text())
            assert next(row["data"]["notes"] for row in exported if row["entry_date"] == TODAY) == api.row()["data"]["notes"]
            assert api.save_attempts == attempts
            assert not api.errors and not errors, (api.errors, errors)
        finally:
            context.close()
    return len(modes)


def run_generated_field_recovery(browser, base, width):
    for action, field in [("finish", "finishedAt"), ("portion", "nutritionEditedAt")]:
        context, page, api, errors = new_page(browser, base, width)
        try:
            api.save_fault = "abort-after-commit-offline"
            if action == "finish":
                page.locator("#finish-day").click()
                dialog = page.locator("#finish-panel")
                submit = dialog.locator("#confirm-finish")
                error = dialog.locator("#finish-error")
            else:
                page.locator('details[data-view-detail="food"] > summary').click()
                page.locator('details[data-meal-disclosure="0"] > summary').click()
                page.locator('[data-meal-action="portion"]').first.click()
                dialog = page.locator("#meal-panel")
                dialog.locator('[name="factor"]').fill("0.5")
                submit = dialog.get_by_role("button", name="Save portion")
                error = dialog.locator("#meal-error")
            submit.click()
            expect(error).to_contain_text("Couldn't verify the save")
            assert api.save_attempts == 1 and len(api.saves) == 1
            original = copy.deepcopy(api.row())
            assert original["data"].get(field)
            page.clock.fast_forward(12000)
            api.fail_lists = False
            submit.click()
            expect(dialog).to_have_count(0)
            assert api.save_attempts == 1 and len(api.saves) == 1
            assert api.row() == original
            if action == "finish":
                assert api.row()["data"]["status"] == "Saved"
                expect(page.locator("#app")).to_contain_text("Day complete. Weekly trackers updated.")
            else:
                assert api.row()["data"]["meals"][0]["calories"] == 100
                expect(page.locator("#app")).to_contain_text("Portion updated.")
            assert not errors and not api.errors, (errors, api.errors)
        finally:
            context.close()


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    base = os.environ.get("SITE_URL", "").strip()
    server = None
    if not base:
        server = ThreadingHTTPServer(("127.0.0.1", 0),
                                     functools.partial(QuietHandler, directory=str(ROOT)))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}/"
    if not base.endswith("/"):
        base += "/"
    results = []
    try:
        with sync_playwright() as playwright:
            for name in os.environ.get("CHECKIN_BROWSERS", "chromium").split(","):
                name = name.strip()
                assert name in {"chromium", "webkit"}, name
                options = {"headless": True}
                executable = os.environ.get("CHECKIN_CHROMIUM_EXECUTABLE")
                if name == "chromium" and executable:
                    options["executable_path"] = executable
                browser = getattr(playwright, name).launch(**options)
                try:
                    for width in [320, 390]:
                        result = run_acceptance(browser, base, name, width)
                        results.append(result)
                        run_generated_field_recovery(browser, base, width)
                        print(f"PASS {name} {width}px: Finish Day and meal correction recover without rewriting", flush=True)
                        print(f"PASS {name} {width}px: {run_save_recovery(browser, base, width)} save-recovery cases", flush=True)
                        print(f"PASS {name} {width}px: {len(result['passed'])} acceptance groups", flush=True)
                finally:
                    browser.close()
        (OUT / "results.json").write_text(json.dumps(results, indent=2) + "\n")
        print(f"PASS {sum(len(r['passed']) for r in results)} energy acceptance groups; API fully mocked")
    finally:
        if server:
            server.shutdown()


if __name__ == "__main__":
    main()
