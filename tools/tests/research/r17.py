"""Exercise the advisor inbox over the leased service and the real Web routes."""

from datetime import date, datetime, time, timedelta
import json
from pathlib import Path
import runpy
from time import monotonic, sleep
from urllib.error import URLError
from urllib.parse import urlencode
from uuid import UUID
from zoneinfo import ZoneInfo

from host_db import query


TOOLS = Path(__file__).resolve().parents[2]
JOURNALS = runpy.run_path(str(TOOLS / "test-journals"))
REPORTS = runpy.run_path(str(Path(__file__).with_name("r13.py")))
TOPICS = runpy.run_path(str(Path(__file__).with_name("r02.py")))
assert_absent = REPORTS["assert_absent"]
raw_request = REPORTS["raw_request"]

EXPECTED_MIGRATION = 43
BEIJING = ZoneInfo("Asia/Shanghai")
FORBIDDEN = {"status": 403, "code": "FORBIDDEN"}
MISSING = {"status": 404, "code": "NOT_FOUND"}
INVALID = {"status": 422, "code": "INVALID_FIELDS"}
QUESTION = "R17 私密求助：请复核仪器读数"
PRIVATE_NOTE = "R17 私密跟进：等候复检材料"
PRIVATE_REPORT = "R17 私人周报：登记原始对照读数"
PRIVATE_FEEDBACK = "R17 私密反馈：请核对原始采样记录"
WORK_TITLE = "R17 有效工作汇报"
BROWSER_TASK = "R17 浏览器待验收实验"
BROWSER_HELP = "R17 浏览器私密求助"


def seed(binary, origin):
    accounts = JOURNALS["seed"](binary, origin)
    for member, advisor, year in ((accounts.student, accounts.advisor, "2026-09"),
                                  (accounts.other, None, "2025-09")):
        change_person(accounts.admin, member, advisorId=advisor.id if advisor else None,
                      enrollmentMonth=year)
    for role, name, fields in (
        ("browser", "R17 浏览学生", {"advisorId": accounts.peer.id, "enrollmentMonth": "2024-09"}),
        ("departing", "R17 离组验证", {"advisorId": accounts.advisor.id}),
        ("boundary", "R17 北京周界", {}),
        ("partial", "R17 周界之后", {}),
    ):
        person = accounts.admin.request("POST", "people", {"name": name, "kind": "student", **fields}, status=201)
        client, account_id = JOURNALS["fixtures"]["setup_account"](
            accounts.admin, origin, person["id"], person["version"], f"r17-{role}@example.test",
            complete_student=True,
        )
        setattr(accounts, role, JOURNALS["Member"](client, person, account_id))
    return accounts


def change_person(admin, member, **fields):
    path = f"people/{member.id}"
    version = admin.request("GET", path)["version"]
    return admin.request("PATCH", path, {"version": version, **fields})


def board(actor, **filters):
    suffix = "?" + urlencode(filters) if filters else ""
    return actor.request("GET", "research/board" + suffix)


def board_row(actor, member, **filters):
    page = board(actor, name=member.person["name"], **filters)
    [row] = page["rows"]
    assert row["studentId"] == member.id and page["total"] == 1, page
    return page, row


def create_task(advisor, student, title, **fields):
    return advisor.request("POST", "tasks", {
        "assigneeId": student.id, "title": title, **fields,
    }, status=201)["task"]


def status(actor, task, state):
    return actor.request("POST", f"tasks/{task['id']}/status", {
        "version": task["version"], "status": state,
    })["task"]


def request_help(member, question, **fields):
    return member.client.request("POST", "guidance", {"question": question, **fields}, status=201)


def notices(actor, kind=None, **fields):
    items = actor.request("GET", "notifications")["items"]
    if kind is None:
        return items
    return [item for item in items if (source := item["source"]) and source["kind"] == kind
            and all(source.get(key) == value for key, value in fields.items())]


def source_path(notice):
    return f"notifications/{notice['id']}/source"


def check_inbox_items(accounts, today):
    mentor, peer, student = accounts.advisor.client, accounts.peer.client, accounts.student
    overdue = create_task(mentor, student, "R17 超期实验", dueDate=str(today - timedelta(days=2)))
    review = status(student.client, create_task(mentor, student, "R17 待验收实验"), "pending_review")
    thread = request_help(student, QUESTION, taskId=overdue["id"])
    expected = {("guidance", thread["id"], "advisor"), ("overdue", overdue["id"], "student"),
                ("pending_review", review["id"], "advisor")}
    for filters in ({}, {"todo": "all"}, {"todo": "guidance"}, {"todo": "pending_review"},
                    {"attention": "overdue"}, {"todo": "guidance", "attention": "overdue"}):
        page, row = board_row(mentor, student, **filters)
        assert page["counts"] == {"people": 1, "items": 3}, (filters, page)
        assert len(row["todos"]) == 3
        assert {(item["kind"], item["id"], item["owner"]) for item in row["todos"]} == expected
        assert row["alerts"] == []
    for name, value in (("todo", "overdue"), ("attention", "guidance")):
        mentor.request("GET", "research/board?" + urlencode({name: value}), **INVALID)
    assert board(mentor, name=student.person["name"], todo="deadline_change")["rows"] == []

    [notice] = notices(mentor, "guidance", id=thread["id"])
    assert mentor.request("GET", source_path(notice)) == {"kind": "guidance", "id": thread["id"]}
    assert_absent(notice, QUESTION, overdue["title"])
    assert notices(peer, "guidance", id=thread["id"]) == []
    mentor.request("PUT", f"notifications/{notice['id']}/read")
    [read] = notices(mentor, "guidance", id=thread["id"])
    assert read["readAt"]
    assert board_row(mentor, student, todo="guidance")[0]["counts"]["items"] == 3

    status(mentor, review, "completed")
    page, row = board_row(mentor, student, todo="guidance")
    assert page["counts"] == {"people": 1, "items": 2}
    assert {item["kind"] for item in row["todos"]} == {"guidance", "overdue"}
    assert board(mentor, name=student.person["name"], todo="pending_review")["total"] == 0
    print("R17 HTTP: one student, three distinct items through each filter; reading preserves all items; acceptance removes one", flush=True)
    return overdue, thread, notice


def check_paging_and_fallback(accounts):
    mentor, peer, student, other = accounts.advisor.client, accounts.peer.client, accounts.student, accounts.other
    help_thread = request_help(other, "R17 未分配导师学生的求助")
    for actor in (mentor, peer):
        _, row = board_row(actor, other, todo="guidance")
        [todo] = row["todos"]
        assert (todo["kind"], todo["id"]) == ("guidance", help_thread["id"])
        assert len(notices(actor, "guidance", id=help_thread["id"])) == 1
    filters = {"name": "学生", "todo": "guidance", "limit": 1}
    for offset, ids in enumerate(([student.id], [other.id], [])):
        page = board(mentor, **filters, offset=offset)
        assert [row["studentId"] for row in page["rows"]] == ids, page
        assert page["total"] == 2 and page["counts"] == {"people": 2, "items": 3}, page
    assert board(mentor, name=accounts.unopened["name"], attention="no_arrangement")["total"] == 1
    [empty] = board(mentor, name=accounts.unopened["name"])["rows"]
    assert empty["studentId"] == accounts.unopened["id"]
    assert empty["progress"] is empty["mainProgress"] is empty["report"] is empty["nextTask"] is None
    assert empty["todos"] == empty["alerts"] == []
    print("R17 HTTP: missing advisor reaches both advisors and filtered totals hold on first, second and empty pages", flush=True)
    return help_thread


def check_deadline_race(db, accounts, task, today):
    mentor, peer, student = accounts.advisor.client, accounts.peer.client, accounts.student
    path = f"tasks/{task['id']}"
    due = str(today + timedelta(days=7))
    opened = student.client.request("POST", path + "/deadline-requests", {
        "version": task["version"], "requestedDueDate": due, "note": "R17 仪器排期",
    }, status=201)
    request_id = opened["pendingDeadlineRequest"]["id"]
    decision = f"{path}/deadline-requests/{request_id}/decision"
    body = {"version": opened["task"]["version"], "outcome": "approved"}
    student.client.request("POST", decision, body, **FORBIDDEN)
    for actor in (mentor, peer):
        _, row = board_row(actor, student, todo="deadline_change")
        [pending] = [item for item in row["todos"] if item["kind"] == "deadline_change"]
        assert pending["id"] == request_id and pending["taskId"] == task["id"]

    accepted = JOURNALS["simultaneous"](lambda actor: actor.request("POST", decision, body, status=(200, 409)),
                                       (mentor, peer))
    assert accepted["task"]["dueDate"] == due
    [event] = [event for event in accepted["timeline"]
               if event.get("deadline", {}).get("requestId") == request_id and event["deadline"]["afterDueDate"] == due]
    assert query(db, f"""SELECT count(*) FROM labtrack.notification
                         WHERE recipient_account_id = '{UUID(student.account_id)}' AND event_id = '{UUID(event['id'])}'""") == "1"
    for actor in (mentor, peer):
        assert board(actor, name=student.person["name"], todo="deadline_change")["total"] == 0
        assert board(actor, name=student.person["name"], attention="overdue")["total"] == 0
    assert board_row(mentor, student, todo="guidance")[0]["counts"] == {"people": 1, "items": 1}
    print("R17 HTTP: concurrent deadline decisions returned 200 and 409, with one accepted event and one student receipt", flush=True)
    return accepted["task"]


def check_reassignment(origin, accounts, task, thread, notice):
    admin, old, new = accounts.admin, accounts.advisor.client, accounts.peer.client
    student, other = accounts.student, accounts.other
    task = status(student.client, task, "in_progress")
    files = [REPORTS["upload"](actor, task, purpose, label) for actor, purpose, label in (
        (student.client, "student_material", "r17-private-student"),
        (old, "advisor_reference", "r17-private-advisor"),
    )]
    change_person(admin, student, advisorId=accounts.peer.id)
    assert board(old, name=student.person["name"], todo="guidance")["total"] == 0
    _, row = board_row(new, student, todo="guidance")
    [todo] = row["todos"]
    assert (todo["kind"], todo["id"]) == ("guidance", thread["id"])
    [retained] = [item for item in notices(old) if item["id"] == notice["id"]]
    assert retained["source"] is None and retained["readAt"], retained
    private = (QUESTION, task["title"], *(path for path, _ in files))
    assert_absent(retained, *private)
    assert_absent(old.request("GET", source_path(notice), **MISSING), *private)
    new.request("GET", source_path(notice), **MISSING)
    assert new.request("GET", f"guidance?id={thread['id']}")[0]["question"] == QUESTION

    JOURNALS["Client"](origin).request("GET", "research/board?todo=all", status=401)
    for actor in (admin, student.client, other.client, accounts.secretary.client):
        assert_absent(actor.request("GET", "research/board?todo=all", **FORBIDDEN), *private)
    assert other.client.request("GET", f"guidance?id={thread['id']}") == []
    for path, content in files:
        assert raw_request(new, "GET", path, 200)[0] == content
        assert raw_request(student.client, "GET", path, 200)[0] == content
        raw_request(other.client, "GET", path, 404, code="NOT_FOUND")

    for member, allowed in ((accounts.peer, True), (other, False)):
        admin.request("POST", "session/impersonation", {"targetAccountId": member.account_id})
        try:
            assert admin.request("GET", "session")["effective"]["personId"] == member.id
            if allowed:
                assert board_row(admin, student, todo="guidance")[1] == row
            else:
                assert_absent(admin.request("GET", "research/board?todo=all", **FORBIDDEN), *private)
                assert admin.request("GET", f"guidance?id={thread['id']}") == []
                for path, _ in files:
                    raw_request(admin, "GET", path, 404, code="NOT_FOUND")
            assert_absent(admin.request("GET", source_path(notice), **MISSING), *private)
        finally:
            admin.request("DELETE", "session/impersonation")
    print("R17 HTTP: changed advisor receives open work; old receipt, foreign receipt, and effective student deny private sources", flush=True)


def check_source_todos(accounts, today):
    mentor, student = accounts.peer.client, accounts.student
    proposal = student.client.request("POST", "topics", {"title": "R17 待确认的科研课题"}, status=201)
    self_task = student.client.request("POST", "tasks", {"title": "R17 待确认的自建实验"}, status=201)["task"]
    target = REPORTS["create_topic"](mentor, student, "R17 用于关联的协作课题")
    REPORTS["add_collaborator"](mentor, target, accounts.other)
    independent = create_task(mentor, student, "R17 待确认归属的独立任务")
    association = student.client.request("POST", "task-topic-requests", {
        "taskIds": [independent["id"]], "topicId": target["id"],
    }, status=201)
    [thesis] = student.client.request("POST", f"people/{student.id}/thesis-requests", {
        "title": "R17 待确认的学位论文题目",
    }, status=201)["history"]
    yesterday = today - timedelta(days=1)
    journal_path = f"journals/{student.id}/{yesterday}"
    [edit] = student.client.request("POST", journal_path + "/requests", {
        "reason": "R17 补写实验观察",
    })["requests"]
    sources = {"topic_confirmation": proposal["id"], "task_confirmation": self_task["id"],
               "task_topic_request": association["id"], "thesis_request": thesis["id"],
               "journal_edit": edit["id"]}
    for kind, source_id in sources.items():
        _, row = board_row(mentor, student, todo=kind)
        assert [(item["id"], item["owner"]) for item in row["todos"] if item["kind"] == kind] == [(source_id, "advisor")]
    print("R17 HTTP: topic and task confirmation, task association, thesis, and journal edit each retain their domain source", flush=True)


def add_work_report(accounts, student, today):
    first = runpy.run_path(str(Path(__file__).with_name("r01.py")))
    report = first["presentation"](accounts, student, today - timedelta(days=8), "work", WORK_TITLE,
                                   first["paragraph"]("R17 工作记录：核对仪器状态"))
    first["presentation"](accounts, student, today - timedelta(days=2), "literature", "R17 更新的文献汇报",
                          first["paragraph"]("R17 文献来源"))
    mentor = accounts.advisor.client
    path = f"presentations/{report['presentationId']}"
    score = mentor.request("GET", path)["score"]
    mentor.request("PUT", path + "/score", {"scoreVersion": score["version"], "score": 5})
    _, row = board_row(accounts.peer.client, student)
    assert row["lastWorkDate"] == report["date"]
    assert row["progress"] is row["mainProgress"] is None
    before = board(accounts.peer.client)
    score = mentor.request("GET", path)["score"]
    mentor.request("PUT", path + "/score", {"scoreVersion": score["version"], "score": 1})
    assert board(accounts.peer.client) == before
    assert_absent(json.dumps(before, ensure_ascii=False).lower(), "score", "rank", "评分")
    return report


def test_r17(db, origin, accounts):
    today = date.fromisoformat(accounts.student.client.request("GET", "journals")["today"])
    overdue, thread, notice = check_inbox_items(accounts, today)
    fallback = check_paging_and_fallback(accounts)
    overdue = check_deadline_race(db, accounts, overdue, today)
    check_reassignment(origin, accounts, overdue, thread, notice)
    check_source_todos(accounts, today)
    browser = accounts.browser
    submitted = status(browser.client, create_task(accounts.peer.client, browser, BROWSER_TASK), "pending_review")
    browser_help = request_help(browser, BROWSER_HELP)
    work = add_work_report(accounts, browser, today)
    return {"studentId": accounts.student.id, "unopenedId": accounts.unopened["id"],
            "browserId": browser.id, "browserName": browser.person["name"],
            "taskId": submitted["id"], "taskTitle": BROWSER_TASK, "helpId": browser_help["id"],
            "oldNotificationId": notice["id"], "oldHelpId": thread["id"], "oldQuestion": QUESTION,
            "fallbackId": fallback["id"], "workDate": work["date"], "today": str(today)}


def alert_path(alert):
    return f"research/alerts/{alert['id']}"


def follow_up(actor, alert, action, *, expected=None, **fields):
    return actor.request("POST", alert_path(alert) + "/follow-up", {
        "version": alert["version"], "action": action, **fields,
    }, **(expected or {}))


def wait_for(description, observed):
    deadline = monotonic() + 12
    while not (value := observed()):
        assert monotonic() < deadline, f"Timed out waiting for {description}"
        sleep(0.1)
    return value


def start_reporting_while_stopped(db, origin, accounts, older, newer):
    try:
        JOURNALS["Client"](origin).request("GET", "health")
    except URLError:
        pass
    else:
        raise AssertionError("reporting fixture was written before shutdown")
    since = older - timedelta(days=7)
    query(db, f"UPDATE labtrack.weekly_report_settings SET enabled_at = '{since} 09:00:00+08'")
    for member in (accounts.student, accounts.other, accounts.browser):
        REPORTS["earlier_membership"](db, member, since)
    boundary = datetime.combine(newer, time.min, BEIJING)
    for member, at in ((accounts.boundary, boundary), (accounts.partial, boundary + timedelta(seconds=1))):
        query(db, f"""UPDATE labtrack.weekly_report_membership SET started_at = '{at.isoformat()}'
                      WHERE student_id = '{UUID(member.id)}'""")
    query(db, f"""UPDATE labtrack.weekly_report_membership SET started_at = '{since} 09:00:00+08'
                  WHERE student_id = '{UUID(accounts.departing.id)}'""")


def check_weekly_notifications(db, accounts, current, older, newer):
    mentor, peer, student = accounts.advisor.client, accounts.peer.client, accounts.student
    for actor in (mentor, peer):
        wait_for(f"the {newer} missing-report digest", lambda: notices(actor, "weekly_report_missing", date=str(newer)))
        for week in (older, newer):
            [digest] = notices(actor, "weekly_report_missing", date=str(week))
            assert actor.request("GET", source_path(digest)) == digest["source"]
            assert_absent(digest, PRIVATE_REPORT, PRIVATE_NOTE, QUESTION)
    for member in (student, accounts.other, accounts.browser):
        for week in (older, newer):
            [late] = notices(member.client, "weekly_report_reminder", date=str(week))
            assert late["source"]["personId"] == member.id
            assert member.client.request("GET", source_path(late)) == late["source"]
            accounts.partial.client.request("GET", source_path(late), **MISSING)
    assert notices(accounts.boundary.client, "weekly_report_reminder", date=str(older)) == []
    [boundary_notice] = notices(accounts.boundary.client, "weekly_report_reminder", date=str(newer))
    assert boundary_notice["source"]["personId"] == accounts.boundary.id
    assert notices(accounts.partial.client, "weekly_report_reminder", date=str(newer)) == []
    now = datetime.now(BEIJING)
    due_reminder = datetime.combine(current + timedelta(days=4), time(9), BEIJING)
    upcoming = notices(student.client, "weekly_report_reminder", date=str(current))
    assert len(upcoming) == int(now >= due_reminder), upcoming
    scheduled = ("'weekly_report_reminder', 'weekly_report_missing', 'research_alert'")
    assert query(db, f"""SELECT count(*) FROM labtrack.notification
                         WHERE recipient_account_id = '{UUID(accounts.departing.account_id)}'
                           AND source_kind IN ({scheduled})""") == "0"
    assert board(mentor, name=accounts.departing.person["name"])["total"] == 0
    mentor.request("GET", f"research/board/{accounts.departing.id}", **MISSING)
    [boundary] = board(mentor, name=accounts.boundary.person["name"], attention="missing_report")["rows"]
    assert boundary["report"] == {"weekStart": str(newer), "state": "missing", "version": None, "readAt": None}
    partial = board_row(mentor, accounts.partial)[1]
    assert partial["report"] is None and partial["alerts"] == []
    assert board(mentor, name=accounts.partial.person["name"], attention="missing_report")["total"] == 0
    print("R17 scheduler: recovered two missed weeks, one digest per advisor and week, Beijing Monday boundary, excluded departed student", flush=True)


def check_snooze(accounts, other, today, older, newer):
    old, new = accounts.advisor.client, accounts.peer.client
    page, row = board_row(old, other, attention="missing_report")
    assert page["counts"] == {"people": 1, "items": 3}, page
    [alert] = [item for item in row["alerts"] if item["reason"] == "missing_report"]
    assert alert["weeks"] == [str(older), str(newer)] and alert["readAt"] is None
    assert alert["state"] == "active" and alert["history"] == []
    [old_notice] = notices(old, "research_alert", id=alert["id"])
    assert old.request("GET", source_path(old_notice)) == old_notice["source"]
    path = alert_path(alert)
    receipt = old.request("PUT", path + "/read")
    assert receipt["id"] == alert["id"] and receipt["readAt"]
    assert old.request("PUT", path + "/read") == receipt
    assert old.request("GET", path + "/follow-up") == {**alert, "readAt": receipt["readAt"]}
    assert new.request("GET", path + "/follow-up")["readAt"] is None
    assert board_row(old, other, attention="missing_report")[0]["counts"] == page["counts"]
    follow_up(old, alert, "snooze", expected=INVALID)
    follow_up(old, alert, "snooze", expected=INVALID, reviewOn=str(today))
    follow_up(new, alert, "snooze", expected=INVALID, reviewOn=str(today + timedelta(days=1)), note="超" * 1001)
    date_next = str(today + timedelta(days=2))
    snoozed = follow_up(old, alert, "snooze", reviewOn=date_next, note=PRIVATE_NOTE)
    assert (snoozed["state"], snoozed["version"], snoozed["reviewOn"]) == ("snoozed", alert["version"] + 1, date_next)
    [event] = snoozed["history"]
    assert (event["action"], event["advisorId"], event["reviewOn"], event["note"]) == (
        "snooze", accounts.advisor.id, date_next, PRIVATE_NOTE,
    )
    follow_up(new, alert, "resolve", expected={"status": 409, "code": "STALE_VERSION"})
    assert board(old, name=other.person["name"], attention="missing_report")["total"] == 0
    change_person(accounts.admin, other, advisorId=accounts.peer.id)
    assert board(old, name=other.person["name"], todo="guidance")["total"] == 0
    current = new.request("GET", path + "/follow-up")
    assert current == {**snoozed, "readAt": None}
    [retained] = [item for item in notices(old) if item["id"] == old_notice["id"]]
    assert retained["source"] is None
    for response in (retained, old.request("GET", source_path(old_notice), **MISSING),
                     old.request("GET", path + "/follow-up", **MISSING),
                     follow_up(old, current, "resolve", expected=MISSING),
                     follow_up(other.client, current, "resolve", expected=FORBIDDEN)):
        assert_absent(response, PRIVATE_NOTE, PRIVATE_REPORT)
    return current


def set_review_due(db, alert, today):
    # Place the recorded follow-up on today's Beijing boundary without changing the server clock.
    query(db, f"""UPDATE labtrack.research_alert_followup SET review_on = '{today}'
                  WHERE alert_id = '{UUID(alert['id'])}' AND version = {int(alert['version'])}""")


def check_due_review(accounts, alert, today):
    mentor, other = accounts.peer.client, accounts.other
    path = alert_path(alert)
    current = mentor.request("GET", path + "/follow-up")
    assert (current["state"], current["version"], current["reviewOn"]) == ("active", alert["version"], str(today))
    _, row = board_row(mentor, other, attention="missing_report")
    assert [(item["id"], item["state"]) for item in row["alerts"] if item["reason"] == "missing_report"] == [(alert["id"], "active")]
    reviewed = follow_up(mentor, current, "review", note="R17 已复查原始记录")
    resolved = follow_up(mentor, reviewed, "resolve", note="R17 已完成线下跟进")
    assert resolved["state"] == "resolved" and resolved["version"] == reviewed["version"] + 1
    assert resolved["history"][:len(current["history"])] == current["history"]
    assert [(item["action"], item["advisorId"]) for item in resolved["history"]] == [
        ("snooze", accounts.advisor.id), ("review", accounts.peer.id), ("resolve", accounts.peer.id),
    ]
    assert mentor.request("GET", path + "/follow-up") == resolved
    assert board(mentor, name=other.person["name"], attention="missing_report")["total"] == 0
    assert board_row(mentor, other, todo="guidance")[1]["studentId"] == other.id
    follow_up(mentor, resolved, "resolve", expected={"status": 409, "code": "ALERT_RESOLVED"})
    print("R17 HTTP: first read is idempotent, snooze hides and due review returns, changed advisor sees history, resolve preserves independent work", flush=True)


def prepare_browser(db, accounts, data, older, newer, current):
    member, mentor = accounts.browser, accounts.peer.client
    title = "R17 已开展的主课题"
    TOPICS["set_title"](mentor, member, title)
    topic = TOPICS["main_topic"](member, title)
    # Preserve two already completed reporting weeks before the current effective conclusion.
    REPORTS["submit_report"](member, older, summary=PRIVATE_REPORT)
    report = REPORTS["submit_report"](member, newer, summary=PRIVATE_REPORT)
    conclusion = "R17 有效结论：已经排除仪器校准偏差"
    effective = REPORTS["submit_report"](member, current, progress=[{"topicId": topic["id"], "conclusion": conclusion}])
    [progress] = effective["progress"]
    _, row = board_row(mentor, member, todo="report_review")
    assert row["report"] == {"weekStart": str(newer), "state": "submitted", "version": report["version"], "readAt": None}
    assert row["lastWorkDate"] == data["workDate"]
    for field in ("progress", "mainProgress"):
        assert row[field] == {"id": progress["id"], "weekStart": str(current), "reportWeekStart": str(current),
                              "conclusion": conclusion, "topicId": topic["id"], "title": title}

    report_path = REPORTS["report_path"](member, newer)
    mentor.request("POST", report_path + "/feedback", {"version": report["version"], "body": PRIVATE_FEEDBACK}, status=201)
    [feedback] = notices(member.client, "weekly_report", date=str(newer))
    assert_absent(feedback, PRIVATE_REPORT, PRIVATE_FEEDBACK)
    assert member.client.request("GET", source_path(feedback)) == feedback["source"]
    assert member.client.request("GET", report_path)["feedback"][-1]["body"] == PRIVATE_FEEDBACK
    accounts.other.client.request("GET", source_path(feedback), **MISSING)
    assert_absent(accounts.other.client.request("GET", report_path, **MISSING), PRIVATE_REPORT, PRIVATE_FEEDBACK)

    first = member.client.request("POST", "weekly-items", {
        "weekStart": str(newer), "goal": "R17 第一项上周目标", "taskId": data["taskId"],
    }, status=201)
    member.client.request("POST", f"weekly-items/{first['id']}/carry", {"version": first["version"]}, status=201)
    member.client.request("POST", "weekly-items", {
        "weekStart": str(current), "goal": "R17 同一正式任务的另一计划目标", "taskId": data["taskId"],
    }, status=201)
    _, row = board_row(mentor, member, attention="repeated_plan")
    assert row["weekPlan"] == {"weekStart": str(current), "plannedCount": 1, "repeatedCount": 1}
    assert [(item["kind"], item["id"]) for item in row["todos"] if item.get("taskId") == data["taskId"]] == [
        ("pending_review", data["taskId"]),
    ]
    [alert] = [item for item in row["alerts"] if item["reason"] == "no_progress"]
    today = date.fromisoformat(data["today"])
    snoozed = follow_up(mentor, alert, "snooze", reviewOn=str(today + timedelta(days=2)), note=PRIVATE_NOTE)
    assert snoozed["state"] == "snoozed"
    assert board(mentor, name=member.person["name"], attention="no_progress")["total"] == 0
    set_review_due(db, snoozed, today)
    data.update(browserAlertId=alert["id"], latestConclusion=conclusion, latestDueWeek=str(newer),
                reportVersion=report["version"], feedbackNotificationId=feedback["id"])
    print("R17 HTTP: latest due report and recent effective conclusion differ from work history, feedback source is protected, linked plans deduplicate", flush=True)


def test_restarts(db, origin, accounts, data, restart):
    today = date.fromisoformat(data["today"])
    current = today - timedelta(days=today.weekday())
    older, newer = current - timedelta(days=14), current - timedelta(days=7)
    departing = accounts.departing
    path = f"people/{departing.id}"
    accounts.admin.request("POST", path + "/departure", {
        "version": accounts.admin.request("GET", path)["version"], "kind": "graduated",
    }, status=204)
    assert all(notices(actor, "weekly_report_missing") == [] for actor in (accounts.advisor.client, accounts.peer.client))
    restart(lambda: start_reporting_while_stopped(db, origin, accounts, older, newer))
    check_weekly_notifications(db, accounts, current, older, newer)
    alert = check_snooze(accounts, accounts.other, today, older, newer)
    peer = accounts.peer.client
    guidance = notices(peer, "guidance", id=data["fallbackId"])
    assert len(guidance) == 1
    [same_event] = notices(peer, "research_alert", id=alert["id"])
    assert peer.request("GET", source_path(same_event)) == same_event["source"]
    [same_digest] = notices(peer, "weekly_report_missing", date=str(newer))
    [same_reminder] = notices(accounts.student.client, "weekly_report_reminder", date=str(newer))
    def prepare_second_restart():
        set_review_due(db, alert, today)
        at = datetime.combine(newer, time.min, BEIJING)
        query(db, f"""UPDATE labtrack.weekly_report_membership SET started_at = '{at.isoformat()}'
                      WHERE student_id = '{UUID(accounts.partial.id)}'""")

    restart(prepare_second_restart)
    wait_for("the second startup's newly eligible student receipt",
             lambda: notices(accounts.partial.client, "weekly_report_reminder", date=str(newer)))
    current_notices = notices(peer, "research_alert", id=alert["id"])
    assert same_event in current_notices
    [review_due] = [notice for notice in current_notices if notice["id"] != same_event["id"]]
    assert review_due["source"] == same_event["source"]
    assert query(db, f"""SELECT count(*) FROM labtrack.notification n
                         JOIN labtrack.research_alert_followup f ON f.id = n.event_id
                         WHERE n.id = '{UUID(review_due["id"])}'
                           AND f.alert_id = '{UUID(alert["id"])}' AND f.version = {int(alert["version"])}""") == "1"
    assert notices(peer, "weekly_report_missing", date=str(newer)) == [same_digest]
    assert notices(accounts.student.client, "weekly_report_reminder", date=str(newer)) == [same_reminder]
    assert notices(peer, "guidance", id=data["fallbackId"]) == guidance
    check_due_review(accounts, alert, today)
    prepare_browser(db, accounts, data, older, newer, current)
