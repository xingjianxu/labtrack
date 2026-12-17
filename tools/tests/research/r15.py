"""Verify two-week progress alerts through the leased server and browser."""

from datetime import date, datetime, time, timedelta
from pathlib import Path
import runpy
from urllib.parse import urlencode
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from host_db import query


HERE = Path(__file__).resolve().parent
TOPICS = runpy.run_path(str(HERE / "r02.py"))
REVIEWS = runpy.run_path(str(HERE / "r13.py"))

EXPECTED_MIGRATION = 42
ALERTS = "research/alerts"
EXEMPTIONS = ALERTS + "/exemptions"
FORBIDDEN = {"status": 403, "code": "FORBIDDEN"}
MISSING = {"status": 404, "code": "NOT_FOUND"}
INVALID = {"status": 422, "code": "INVALID_FIELDS"}
SHANGHAI = ZoneInfo("Asia/Shanghai")
COLLABORATION_CONCLUSIONS = ("R15 协作课题完成首轮校准", "R15 协作课题确认采样误差")
PRIVATE_SUMMARY = "R15 私人总结：预先登记测量误差"
PRIVATE_DIFFICULTY = "R15 难点：盲测对照不足"
UPDATED_DIFFICULTY = "R15 更新难点：设备校准等待复核"
PRIVATE_LOG = "R15 私有日志：记录温度原始读数"
NEGATIVE = "R15 低温窗口已排除原先的吸附假设"
SECOND_RESULT = "R15 第二组对照给出剩余误差范围"
BROWSER_MAIN = "R15 浏览器主课题"
BROWSER_NAME = "R15 补交学生"
BROWSER_CONCLUSIONS = ("R15 证实空白对照无信号", "R15 排除采样时序假设")
EXEMPTION_BROWSER_NAME = "R15 豁免学生"
EXEMPTION_BROWSER_MAIN = "R15 豁免场景主课题"


def seed(binary, origin):
    journals = runpy.run_path(str(HERE.parents[1] / "test-journals"))
    accounts = journals["seed"](binary, origin)
    for role, name in (
        ("browser", BROWSER_NAME), ("exemption_browser", EXEMPTION_BROWSER_NAME),
        ("gap_student", "R15 跨周豁免学生"), ("source_student", "R15 历史来源学生"),
    ):
        person = accounts.admin.request("POST", "people", {
            "name": name, "kind": "student", "advisorId": accounts.advisor.id,
        }, status=201)
        client, account_id = journals["fixtures"]["setup_account"](
            accounts.admin, origin, person["id"], person["version"], "r15-" + role.replace("_", "-") + "@example.test",
            complete_student=True,
        )
        setattr(accounts, role, journals["Member"](client, person, account_id))
    return accounts


def alert_path(member):
    return ALERTS + "?" + urlencode({"studentId": member.id})


def fetch_alerts(actor, member):
    alerts = actor.request("GET", alert_path(member))
    assert all(alert["studentId"] == member.id for alert in alerts)
    ids = {alert["id"] for alert in alerts}
    assert len(ids) == len(alerts), "the same alert ID appeared more than once"
    return alerts


def active_alerts(alerts):
    active = [alert for alert in alerts if alert["state"] == "active"]
    by_reason = {(alert["scope"], alert["reason"]): alert for alert in active}
    assert len(by_reason) == len(active), "more than one active alert for a scope and reason"
    return by_reason


def assert_weeks(alert, older, newer, *, submitted=(True, True)):
    weeks = (older, newer)
    assert alert["weeks"] == [str(week) for week in weeks]
    assert len(alert["evidence"]) == len(weeks)
    for evidence, week, is_submitted in zip(alert["evidence"], weeks, submitted, strict=True):
        assert evidence["weekStart"] == str(week)
        assert datetime.fromisoformat(evidence["dueAt"]) == datetime.combine(
            week + timedelta(days=7), time.min, SHANGHAI,
        )
        assert (evidence["required"], evidence["exempt"], evidence["submitted"]) == (True, False, is_submitted)
        assert (evidence["reportVersion"] is not None) is is_submitted


def assert_resolved(alerts, original):
    [resolved] = [alert for alert in alerts if alert["id"] == original["id"]]
    assert resolved["state"] == "resolved" and resolved["version"] > original["version"]
    assert resolved["history"][:len(original["history"])] == original["history"]
    latest = resolved["history"][-1]
    for key in ("version", "state", "weeks", "evidence"):
        assert latest[key] == resolved[key]
    return resolved


def main_start(db, main, since):
    REVIEWS["backdate_topic"](db, main, since)
    query(db, f"""
        UPDATE labtrack.research_topic_main SET started_at = '{since} 12:00:00+08'::timestamptz
        WHERE topic_id = '{UUID(main["id"])}' AND ended_at IS NULL;
    """)


def prepare_weeks(db, accounts):
    student = accounts.student
    current = REVIEWS["week_of"](date.fromisoformat(student.client.request("GET", "journals")["today"]))
    older, newer = current - timedelta(days=14), current - timedelta(days=7)
    since = older - timedelta(days=7)
    query(db, f"UPDATE labtrack.weekly_report_settings SET enabled_at = '{since} 12:00:00+08'::timestamptz")
    for member in (student, accounts.other, accounts.browser, accounts.exemption_browser, accounts.source_student):
        REVIEWS["earlier_membership"](db, member, since)
    return older, newer, current


def prepare_collaboration(db, accounts, older, newer):
    advisor, student, other = accounts.advisor, accounts.student, accounts.other
    TOPICS["assign"](accounts.admin, student, advisor)
    TOPICS["set_title"](advisor.client, student, "R15 主课题")
    main = TOPICS["main_topic"](student, "R15 主课题")
    shared = REVIEWS["create_topic"](advisor.client, other, "R15 跨组协作课题")
    REVIEWS["add_collaborator"](advisor.client, shared, student)
    since = older - timedelta(days=7)
    main_start(db, main, since)
    REVIEWS["backdate_topic"](db, shared, since)
    query(db, f"""
        UPDATE labtrack.topic_membership SET joined_at = '{since} 12:00:00+08'::timestamptz
        WHERE topic_id = '{UUID(shared["id"])}' AND student_id = '{UUID(student.id)}' AND ended_at IS NULL;
    """)
    reports = []
    for week, conclusion in zip((older, newer), COLLABORATION_CONCLUSIONS, strict=True):
        report = REVIEWS["submit_report"](
            student, week, summary=PRIVATE_SUMMARY, difficulties=PRIVATE_DIFFICULTY,
            progress=[{"conclusion": conclusion, "topicId": shared["id"]}],
        )
        [progress] = report["progress"]
        assert (progress["topicId"], progress["weekStart"], progress["valid"]) == (shared["id"], str(week), True)
        reports.append(report)
    return main, shared, reports


def exempt(advisor, member, week, topic=None, **expected):
    body = {
        "studentId": member.id, "topicId": topic and topic["id"], "from": str(week), "to": str(week),
        "reason": "R15 有效期内仪器检修",
    }
    result = advisor.request("POST", EXEMPTIONS, body, **(expected or {"status": 201}))
    if advisor.status == 201:
        assert UUID(result["id"])
        assert {key: result[key] for key in body} == body
    return result


def check_missing_and_partial_weeks(db, accounts, older, newer):
    other, advisor = accounts.other, accounts.advisor.client
    since = older - timedelta(days=7)
    query(db, f"UPDATE labtrack.weekly_report_settings SET enabled_at = '{older} 12:00:00+08'::timestamptz")
    assert not active_alerts(fetch_alerts(advisor, other)), "the feature-enabled partial week counted"
    query(db, f"UPDATE labtrack.weekly_report_settings SET enabled_at = '{since} 12:00:00+08'::timestamptz")
    REVIEWS["earlier_membership"](db, other, older)
    assert not active_alerts(fetch_alerts(advisor, other)), "the partial membership week counted"
    REVIEWS["earlier_membership"](db, other, since)

    REVIEWS["submit_report"](other, older, difficulties=PRIVATE_DIFFICULTY)
    missing = active_alerts(fetch_alerts(advisor, other))
    assert set(missing) == {("student", "missing_report"), ("student", "verify_progress")}, missing
    for item in missing.values():
        assert item["topicId"] is None
        assert_weeks(item, older, newer, submitted=(True, False))
        assert item["evidence"][0]["difficulties"] == PRIVATE_DIFFICULTY
        assert item["evidence"][1]["progress"] == []

    late = REVIEWS["submit_report"](other, newer)
    caught_up = fetch_alerts(advisor, other)
    for original in missing.values():
        assert_resolved(caught_up, original)
    active = active_alerts(caught_up)
    assert set(active) == {("student", "no_progress")}
    personal = active["student", "no_progress"]
    assert_weeks(personal, older, newer)
    assert personal["evidence"][1]["reportVersion"] == late["version"]
    exempt(advisor, other, newer + timedelta(days=6))
    after_exemption = fetch_alerts(advisor, other)
    assert not active_alerts(after_exemption)
    resolved = assert_resolved(after_exemption, personal)
    assert resolved["evidence"][1]["exempt"]
    print("R15 HTTP: complete reporting and membership weeks, missing and verify, backfill, personal exemption", flush=True)


def check_privacy(origin, accounts, main, shared, report, newer, task, files):
    advisor, student, other = accounts.advisor.client, accounts.student, accounts.other.client
    alert_url = alert_path(student)
    old_report = REVIEWS["report_path"](student, newer) + f"?version={report['version']}"
    private = (PRIVATE_SUMMARY, PRIVATE_DIFFICULTY, PRIVATE_LOG, NEGATIVE, task["title"], *(path for path, _ in files))
    exempt(other, student, newer, main, **FORBIDDEN)
    exempt(advisor, student, newer, shared, **MISSING)
    invalid = {"studentId": student.id, "from": str(newer), "to": str(newer - timedelta(days=1)), "reason": "R15"}
    advisor.request("POST", EXEMPTIONS, invalid, **INVALID)
    advisor.request("GET", ALERTS + "?studentId=" + str(uuid4()), **MISSING)
    type(advisor)(origin).request("GET", alert_url, status=401)
    for actor in (student.client, other, accounts.admin, accounts.secretary.client):
        REVIEWS["assert_absent"](actor.request("GET", alert_url, **FORBIDDEN), *private)
    REVIEWS["assert_absent"](other.request("GET", old_report, **MISSING), *private)
    for path, content in files:
        assert REVIEWS["raw_request"](student.client, "GET", path, 200)[0] == content
        assert REVIEWS["raw_request"](advisor, "GET", path, 200)[0] == content
        REVIEWS["raw_request"](other, "GET", path, 404, code="NOT_FOUND")

    admin = accounts.admin
    for member, status in ((accounts.advisor, 200), (accounts.other, 403)):
        admin.request("POST", "session/impersonation", {"targetAccountId": member.account_id})
        try:
            result = admin.request("GET", alert_url, status=status)
            if status == 403:
                REVIEWS["assert_absent"](result, *private)
                REVIEWS["assert_absent"](admin.request("GET", old_report, **MISSING), *private)
                exempt(admin, student, newer, main, **FORBIDDEN)
                for path, _ in files:
                    REVIEWS["raw_request"](admin, "GET", path, 404, code="NOT_FOUND")
            else:
                assert result == fetch_alerts(advisor, student)
                assert admin.request("GET", old_report)["summary"] == PRIVATE_SUMMARY
                for path, content in files:
                    assert REVIEWS["raw_request"](admin, "GET", path, 200)[0] == content
        finally:
            admin.request("DELETE", "session/impersonation")


def check_corrections(db, origin, accounts, main, shared, reports, older, newer, current, original):
    advisor, student = accounts.advisor.client, accounts.student
    path = REVIEWS["report_path"](student, newer)
    collaboration = {"id": reports[1]["progress"][0]["id"]}
    reworded = REVIEWS["revise"](
        student.client, path, reports[1]["version"], summary=PRIVATE_SUMMARY,
        difficulties=UPDATED_DIFFICULTY, nextPlanReason="R15 等待原始读数", progress=[collaboration],
    )
    active = active_alerts(fetch_alerts(advisor, student))
    assert set(active) == {("main", "no_progress")}
    [updated] = active.values()
    assert updated["id"] == original["id"] and updated["version"] > original["version"]
    assert updated["evidence"][1]["difficulties"] == UPDATED_DIFFICULTY
    assert updated["history"][:-1] == original["history"]

    task = REVIEWS["create_task"](advisor, student, "R15 私有任务：温度对照", topicId=main["id"])
    student_file = REVIEWS["upload"](student.client, task, "student_material", "r15-student-material")
    advisor_file = REVIEWS["upload"](advisor, task, "advisor_reference", "r15-advisor-reference")
    source = REVIEWS["add_log"](student.client, task, PRIVATE_LOG, [student_file[0]])
    REVIEWS["backdate_task"](db, task, f"{newer + timedelta(days=2)} 11:00:00+08")
    revised = REVIEWS["revise"](
        student.client, path, reworded["version"], summary=PRIVATE_SUMMARY, difficulties=PRIVATE_DIFFICULTY,
        nextPlanReason="R15 继续复核对照组",
        progress=[
            collaboration,
            {"conclusion": NEGATIVE, "sourceId": source["id"], "taskId": task["id"]},
            {"conclusion": SECOND_RESULT, "topicId": main["id"]},
        ],
    )
    _, first, second = revised["progress"]
    assert (first["conclusion"], second["conclusion"]) == (NEGATIVE, SECOND_RESULT)
    clear = fetch_alerts(advisor, student)
    assert not active_alerts(clear)
    resolved = assert_resolved(clear, updated)
    assert {entry["conclusion"] for entry in resolved["evidence"][1]["progress"]} == {NEGATIVE, SECOND_RESULT}

    # A later reference retains the original occurrence and does not restart a two-week window.
    repeated = REVIEWS["submit_report"](student, current, progress=[{"id": first["id"]}])
    [reference] = repeated["progress"]
    assert (reference["id"], reference["weekStart"]) == (first["id"], str(newer))
    assert first["id"] not in REVIEWS["effective"](advisor, student, current)
    assert_resolved(fetch_alerts(advisor, student), original)

    first_path = f"progress/{first['id']}/corrections"
    second_path = f"progress/{second['id']}/corrections"
    move = {"version": first["version"], "topicId": shared["id"], "valid": True, "reason": "R15 改归协作课题"}
    moved = advisor.request("POST", first_path, move)
    assert not active_alerts(fetch_alerts(advisor, student)), "a second valid conclusion remains on the main topic"
    invalid = {"version": second["version"], "topicId": main["id"], "valid": False, "reason": "R15 对照校验不充分"}
    race = REVIEWS["write_race"](origin, advisor, "POST", second_path, [invalid, invalid], (200, 409))
    assert sorted(status for status, _ in race) == [200, 409]
    [rejected] = [payload for status, payload in race if status == 409]
    assert rejected["code"] == "STALE_VERSION"
    active = active_alerts(fetch_alerts(advisor, student))
    assert set(active) == {("main", "no_progress")}, active
    reactivated = active["main", "no_progress"]
    assert reactivated["id"] != original["id"]
    assert_weeks(reactivated, older, newer)
    assert reactivated["evidence"][1]["progress"] == []

    restored = advisor.request("POST", first_path, {**move, "version": moved["version"], "topicId": main["id"]})
    alerts = fetch_alerts(advisor, student)
    assert not active_alerts(alerts)
    assert_resolved(alerts, reactivated)
    advisor.request("POST", first_path, {
        "version": restored["version"], "topicId": main["id"], "valid": False, "reason": "R15 待补原始读数",
    })
    current_alerts = fetch_alerts(advisor, student)
    active = active_alerts(current_alerts)
    assert set(active) == {("main", "no_progress")}
    [last] = active.values()
    assert len({last["id"], reactivated["id"], original["id"]}) == 3
    duplicates = REVIEWS["write_race"](origin, advisor, "GET", alert_path(student), [None, None], 200)
    assert duplicates == [(200, current_alerts), (200, current_alerts)]
    historical = advisor.request("GET", f"{path}?version={revised['version']}")
    saved = {item["id"]: item for item in historical["progress"]}
    assert all(saved[item["id"]]["valid"] and saved[item["id"]]["topicId"] == main["id"] for item in (first, second))
    altered_time = advisor.request("GET", alert_path(student) + "&asOf=1900-01-01T00%3A00%3A00Z", status=(200, 422))
    if advisor.status == 200:
        assert altered_time == current_alerts
    check_privacy(origin, accounts, main, shared, revised, newer, task, (student_file, advisor_file))
    print("R15 HTTP: effective negative conclusion, same-week results, correction race and restoration, dedupe, privacy", flush=True)
    return last


def check_main_change_and_pause(db, accounts, main, older, newer, active_main):
    advisor, student = accounts.advisor.client, accounts.student
    exempt(advisor, student, newer + timedelta(days=6), main)
    exempted = fetch_alerts(advisor, student)
    assert not active_alerts(exempted)
    assert assert_resolved(exempted, active_main)["evidence"][1]["exempt"]

    replacement = REVIEWS["create_topic"](advisor, student, "R15 承接课题")
    REVIEWS["backdate_topic"](db, replacement, older - timedelta(days=7))
    request = TOPICS["request_title"](student, "R15 新主课题")
    advisor.request("POST", request + "/decision", {"outcome": "approved", "mainTopicId": replacement["id"]})
    main_now = TOPICS["main_topic"](student, "R15 新主课题")
    assert main_now["id"] == replacement["id"]
    assert not active_alerts(fetch_alerts(advisor, student)), "a new main association needs two full weeks"

    since = older - timedelta(days=7)
    query(db, f"""
        BEGIN;
        UPDATE labtrack.research_topic_main SET started_at = '{since - timedelta(days=7)} 12:00:00+08',
            ended_at = '{since} 12:00:00+08' WHERE topic_id = '{UUID(main["id"])}' AND ended_at IS NOT NULL;
        UPDATE labtrack.research_topic_main SET started_at = '{since} 12:00:00+08'
            WHERE topic_id = '{UUID(replacement["id"])}' AND ended_at IS NULL;
        COMMIT;
    """)
    [alert] = active_alerts(fetch_alerts(advisor, student)).values()
    assert (alert["scope"], alert["reason"], alert["topicId"]) == ("main", "no_progress", replacement["id"])
    paused = TOPICS["decide"](advisor, main_now, "pause", "R15 暂停风险采样")
    alerts = fetch_alerts(advisor, student)
    assert not active_alerts(alerts)
    assert_resolved(alerts, alert)
    query(db, f"""
        BEGIN;
        UPDATE labtrack.research_topic_period SET ended_at = '{newer} 12:00:00+08'
            WHERE topic_id = '{UUID(replacement["id"])}' AND ended_at IS NOT NULL AND state = 'active';
        UPDATE labtrack.research_topic_period SET started_at = '{newer} 12:00:00+08'
            WHERE topic_id = '{UUID(replacement["id"])}' AND ended_at IS NULL AND state = 'paused';
        COMMIT;
    """)
    assert TOPICS["decide"](advisor, paused, "resume", "R15 对照条件已就绪")["state"] == "active"
    assert not active_alerts(fetch_alerts(advisor, student)), "the paused week broke continuity after resuming"
    print("R15 HTTP: topic exemption, main adoption, complete active weeks and pause", flush=True)


def prepare_browser(db, accounts, older, newer):
    member, advisor = accounts.browser, accounts.advisor.client
    TOPICS["set_title"](advisor, member, BROWSER_MAIN)
    main = TOPICS["main_topic"](member, BROWSER_MAIN)
    main_start(db, main, older - timedelta(days=7))
    report = REVIEWS["submit_report"](member, older, summary=PRIVATE_SUMMARY, difficulties=PRIVATE_DIFFICULTY,
                                      progress=[{"conclusion": "R15 浏览器学生完成独立试验"}])
    assert set(active_alerts(fetch_alerts(advisor, member))) == {
        ("student", "missing_report"), ("main", "verify_progress"),
    }
    return {
        "studentId": member.id, "studentName": BROWSER_NAME, "mainTitle": BROWSER_MAIN,
        "weeks": [str(older), str(newer)], "olderVersion": report["version"],
        "privateSummary": PRIVATE_SUMMARY, "difficulty": PRIVATE_DIFFICULTY, "conclusions": BROWSER_CONCLUSIONS,
    }


def prepare_exemption_browser(db, accounts, older, newer):
    member, advisor = accounts.exemption_browser, accounts.advisor.client
    TOPICS["set_title"](advisor, member, EXEMPTION_BROWSER_MAIN)
    main = TOPICS["main_topic"](member, EXEMPTION_BROWSER_MAIN)
    main_start(db, main, older - timedelta(days=7))
    for week in (older, newer):
        REVIEWS["submit_report"](member, week)
    assert set(active_alerts(fetch_alerts(advisor, member))) == {
        ("student", "no_progress"), ("main", "no_progress"),
    }
    return {"studentId": member.id, "studentName": EXEMPTION_BROWSER_NAME, "topicId": main["id"]}


def check_exemption_between_reads(db, accounts, older, newer):
    member, advisor = accounts.gap_student, accounts.advisor.client
    title = "R15 一直在研的主课题"
    TOPICS["set_title"](advisor, member, title)
    main = TOPICS["main_topic"](member, title)
    student_id, topic_id = UUID(member.id), UUID(main["id"])
    first, second, exempt_week = (older - timedelta(days=days) for days in (21, 14, 7))
    since = first - timedelta(days=7)
    main_start(db, main, since)
    REVIEWS["earlier_membership"](db, member, since)
    previous = {
        ("student", "missing_report"): uuid4(),
        ("student", "verify_progress"): uuid4(),
        ("main", "verify_progress"): uuid4(),
    }
    records = ", ".join(
        f"('{alert_id}'::uuid, '{topic_id}'::uuid, '{reason}')" if scope == "main"
        else f"('{alert_id}'::uuid, NULL::uuid, '{reason}')"
        for (scope, reason), alert_id in previous.items()
    )
    # W1/W2 triggered before W3's personal exemption. The service was next queried in W6.
    query(db, f"""
        BEGIN;
        UPDATE labtrack.weekly_report_settings SET enabled_at = '{since} 12:00:00+08'::timestamptz;
        INSERT INTO labtrack.research_progress_exemption (student_id, starts_on, ends_on, reason)
        VALUES ('{student_id}', '{exempt_week}', '{exempt_week + timedelta(days=6)}', 'R15 整周豁免');
        WITH alerts AS (
            INSERT INTO labtrack.research_progress_alert (id, student_id, topic_id, reason, state, version)
            SELECT id, '{student_id}', topic_id, reason, 'active', 1
            FROM (VALUES {records}) AS seeded(id, topic_id, reason)
            RETURNING id
        )
        INSERT INTO labtrack.research_progress_alert_event (alert_id, version, state, occurred_at, evidence)
        SELECT id, 1, 'active', '{exempt_week} 00:00:00+08'::timestamptz, (
            SELECT jsonb_agg(jsonb_build_object('week_start', week, 'required', true, 'exempt', false,
                'report_version', NULL, 'progress_ids', '[]'::jsonb) ORDER BY week)
            FROM (VALUES ('{first}'::date), ('{second}'::date)) AS weeks(week)
        ) FROM alerts;
        COMMIT;
    """)

    alerts = fetch_alerts(advisor, member)
    active = active_alerts(alerts)
    assert set(active) == set(previous), active.keys()
    for key, item in active.items():
        assert_weeks(item, older, newer, submitted=(False, False))
        prior_id = str(previous[key])
        [prior] = [alert for alert in alerts if alert["id"] == prior_id]
        trigger = prior["history"][0]
        assert (trigger["state"], trigger["weeks"], trigger["version"]) == ("active", [str(first), str(second)], 1)
        if key[0] == "main":
            assert prior["id"] == item["id"] and prior["version"] > 1
        else:
            assert (prior["state"], prior["id"] == item["id"], item["version"]) == ("resolved", False, 1), (
                f"{key[1]} retained old ID {prior['id']} in state {prior['state']} across exempt week {exempt_week}"
            )
            assert prior["history"][-1]["state"] == "resolved"
            assert any(week["weekStart"] == str(exempt_week) and week["exempt"] for week in prior["evidence"]), prior
    assert fetch_alerts(advisor, member) == alerts
    print("R15 HTTP: unobserved personal exemption closes earlier IDs and retains the uninterrupted main ID", flush=True)


def check_deleted_log_evidence(db, accounts, older, newer):
    member, advisor = accounts.source_student, accounts.advisor.client
    topic = REVIEWS["create_topic"](advisor, member, "R15 独立协作方向")
    REVIEWS["backdate_topic"](db, topic, older - timedelta(days=7))
    first_text, latest_text = "R15 较早校准结论", "R15 较新校准结论"
    deleted_text, revised_text = "R15 已删除旧日志的原始系数", "R15 任务日志第二版内容"
    REVIEWS["submit_report"](member, older, progress=[{"conclusion": first_text, "topicId": topic["id"]}])
    missing = active_alerts(fetch_alerts(advisor, member))["student", "missing_report"]

    task = REVIEWS["create_task"](advisor, member, "R15 双版本校准日志", topicId=topic["id"])
    log = REVIEWS["add_log"](member.client, task, deleted_text)
    REVIEWS["backdate_task"](db, task, f"{newer + timedelta(days=2)} 11:00:00+08")
    report = REVIEWS["submit_report"](member, newer, progress=[
        {"conclusion": latest_text, "sourceId": log["id"], "taskId": task["id"]},
    ])
    [latest] = report["progress"]
    assert (latest["sourceId"], latest["topicId"], latest["conclusion"]) == (log["id"], topic["id"], latest_text)
    alerts = fetch_alerts(advisor, member)
    resolved = assert_resolved(alerts, missing)
    assert [item["conclusion"] for item in resolved["evidence"][0]["progress"]] == [first_text]
    expected_evidence = [{"id": latest["id"], "reportWeekStart": str(newer), "conclusion": latest_text}]
    assert resolved["evidence"][1]["progress"] == expected_evidence
    board_path = f"research/board/{member.id}"
    expected_board = [{
        "topicId": topic["id"], "title": topic["title"], "weekStart": str(newer),
        "reportWeekStart": str(newer), "conclusion": latest_text,
    }]
    assert advisor.request("GET", board_path)["otherTopicProgress"] == expected_board

    log_path = REVIEWS["task_path"](task) + f"/logs/{log['id']}"
    edited = member.client.request("PATCH", log_path, {
        "version": log["version"], "blocks": REVIEWS["REPORTS"]["document"](revised_text),
    })
    versions = log_path + "/versions"
    assert [item["version"] for item in advisor.request("GET", versions)] == [log["version"], edited["version"]]
    advisor.request("DELETE", versions + f"/{log['version']}", status=204)
    assert [item["version"] for item in advisor.request("GET", versions)] == [edited["version"]]

    path = REVIEWS["report_path"](member, newer)
    for actor in (advisor, member.client):
        for url in (path, f"{path}?version={report['version']}"):
            historical = actor.request("GET", url)
            [projected] = historical["progress"]
            assert (projected["id"], projected["topicId"], projected["conclusion"], projected["valid"]) == (
                latest["id"], topic["id"], latest_text, True,
            )
            assert projected["sourceId"] is None and projected["sourceKind"] is None
            REVIEWS["assert_absent"](historical, deleted_text)
    visible_board = advisor.request("GET", board_path)["otherTopicProgress"]
    [retained] = [alert for alert in fetch_alerts(advisor, member) if alert["id"] == resolved["id"]]
    visible_history = retained["history"][-1]["evidence"][1]["progress"]
    assert (visible_board, visible_history) == (expected_board, expected_evidence), {
        "board": visible_board, "resolved evidence": visible_history,
    }
    assert retained == resolved
    REVIEWS["assert_absent"](retained, deleted_text, log["id"])
    print("R15 HTTP: latest conclusion and resolved evidence survive deletion of an old task log version", flush=True)


def test_r15(db, origin, accounts):
    older, newer, current = prepare_weeks(db, accounts)
    main, shared, reports = prepare_collaboration(db, accounts, older, newer)
    alerts = active_alerts(fetch_alerts(accounts.advisor.client, accounts.student))
    assert set(alerts) == {("main", "no_progress")}, alerts
    before = alerts["main", "no_progress"]
    assert before["topicId"] == main["id"]
    assert_weeks(before, older, newer)
    assert [evidence["reportVersion"] for evidence in before["evidence"]] == [report["version"] for report in reports]
    assert all(evidence["progress"] == [] for evidence in before["evidence"])
    board = accounts.advisor.client.request("GET", f"research/board/{accounts.student.id}")
    assert board["otherTopicProgress"] == [{
        "topicId": shared["id"], "title": shared["title"], "weekStart": str(newer),
        "reportWeekStart": str(newer), "conclusion": COLLABORATION_CONCLUSIONS[1],
    }]
    check_missing_and_partial_weeks(db, accounts, older, newer)
    active_main = check_corrections(db, origin, accounts, main, shared, reports, older, newer, current, before)
    check_main_change_and_pause(db, accounts, main, older, newer, active_main)
    check_deleted_log_evidence(db, accounts, older, newer)
    check_exemption_between_reads(db, accounts, older, newer)
    data = prepare_browser(db, accounts, older, newer)
    return {**data, "exemption": prepare_exemption_browser(db, accounts, older, newer)}
