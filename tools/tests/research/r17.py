"""Exercise the advisor inbox over the leased service and the real Web routes."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta
import json
from pathlib import Path
import runpy
from threading import Barrier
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
PRIVATE_NOTE = "R17 私密跟进：等候复检材料"
PRIVATE_REPORT = "R17 私人周报：登记原始对照读数"
PRIVATE_FEEDBACK = "R17 私密反馈：请核对原始采样记录"
WORK_TITLE = "R17 有效工作汇报"
BROWSER_TASK = "R17 浏览器待验收实验"
BROWSER_DEADLINE = "R17 浏览器待审改期"


def seed(binary, origin):
    accounts = JOURNALS["seed"](binary, origin)
    for member, advisor, year in ((accounts.student, accounts.advisor, "2026-09"),
                                  (accounts.other, None, "2025-09")):
        change_person(accounts.admin, member, advisorId=advisor.id if advisor else None,
                      enrollmentMonth=year)
    for role, name, fields in (
        ("browser", "R17 浏览学生", {"advisorId": accounts.peer.id, "enrollmentMonth": "2024-09"}),
        ("alert_next", "R17 浏览接续", {"advisorId": accounts.peer.id, "enrollmentMonth": "2022-09"}),
        ("departing", "R17 离组验证", {"advisorId": accounts.advisor.id}),
        ("boundary", "R17 北京周界", {"enrollmentMonth": "2023-09"}),
        ("partial", "R17 周界之后", {}),
        ("race_student", "R17 并发离组", {}),
    ):
        person = accounts.admin.request("POST", "people", {"name": name, "kind": "student", **fields}, status=201)
        client, account_id = JOURNALS["fixtures"]["setup_account"](
            accounts.admin, origin, person["id"], person["version"], f"r17-{role}@example.test",
            complete_student=True,
        )
        member = JOURNALS["Member"](client, person, account_id)
        if fields:
            change_person(accounts.admin, member, **fields)
        setattr(accounts, role, member)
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


def open_deadline(member, task, due):
    result = member.client.request("POST", f"tasks/{task['id']}/deadline-requests", {
        "version": task["version"], "requestedDueDate": str(due), "note": "R17 仪器排期",
    }, status=201)
    return result["pendingDeadlineRequest"]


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
    review_task = create_task(mentor, student, "R17 待验收实验")
    before = {item["id"] for item in notices(mentor, "task", id=review_task["id"])}
    review = status(student.client, review_task, "pending_review")
    extended_task = create_task(mentor, student, "R17 用户保留的待审改期")
    deadline = open_deadline(student, extended_task, today + timedelta(days=7))
    overview = student.client.request("GET", f"people/{student.id}/research?view=overview")["overview"]
    assert {t["id"]: t["overdue"] for t in overview["upcoming"]} == {
        overdue["id"]: True, extended_task["id"]: False, review["id"]: False,
    }
    expected = {("deadline_change", deadline["id"], "advisor"), ("overdue", overdue["id"], "student"),
                ("pending_review", review["id"], "advisor")}
    for filters in ({}, {"todo": "all"}, {"todo": "deadline_change"}, {"todo": "pending_review"},
                    {"attention": "overdue"}, {"todo": "deadline_change", "attention": "overdue"}):
        page, row = board_row(mentor, student, **filters)
        assert page["counts"] == {"people": 1, "items": 3}, (filters, page)
        assert len(row["todos"]) == 3
        assert {(item["kind"], item["id"], item["owner"]) for item in row["todos"]} == expected
        assert row["alerts"] == []
    for name, value in (("todo", "overdue"), ("attention", "pending_review")):
        mentor.request("GET", "research/board?" + urlencode({name: value}), **INVALID)
    assert board(mentor, name=student.person["name"], todo="report_review")["rows"] == []

    [notice] = [item for item in notices(mentor, "task", id=review["id"]) if item["id"] not in before]
    assert mentor.request("GET", source_path(notice)) == notice["source"]
    assert any(item["source"] == notice["source"] for item in notices(peer, "task", id=review["id"]))
    mentor.request("PUT", f"notifications/{notice['id']}/read")
    [read] = [item for item in notices(mentor, "task", id=review["id"]) if item["id"] == notice["id"]]
    assert read["readAt"]
    assert board_row(mentor, student, todo="deadline_change")[0]["counts"]["items"] == 3

    status(mentor, review, "completed")
    page, row = board_row(mentor, student, todo="deadline_change")
    assert page["counts"] == {"people": 1, "items": 2}
    assert {item["kind"] for item in row["todos"]} == {"deadline_change", "overdue"}
    assert board(mentor, name=student.person["name"], todo="pending_review")["total"] == 0
    print("R17 HTTP: one student, three distinct items through each filter; reading preserves all items; acceptance removes one", flush=True)
    return overdue


def check_paging(accounts, today):
    mentor, peer, student, other = accounts.advisor.client, accounts.peer.client, accounts.student, accounts.other
    task = create_task(mentor, other, "R17 未分配导师的学生申请改期")
    deadline = open_deadline(other, task, today + timedelta(days=7))
    for actor in (mentor, peer):
        _, row = board_row(actor, other, todo="deadline_change")
        [todo] = row["todos"]
        assert (todo["kind"], todo["id"]) == ("deadline_change", deadline["id"])
    filters = {"name": "学生", "todo": "deadline_change", "limit": 1}
    for offset, ids in enumerate(([student.id], [other.id], [])):
        page = board(mentor, **filters, offset=offset)
        assert [row["studentId"] for row in page["rows"]] == ids, page
        assert page["total"] == 2 and page["counts"] == {"people": 2, "items": 3}, page
    assert board(mentor, name=accounts.unopened["name"], attention="no_arrangement")["total"] == 1
    [empty] = board(mentor, name=accounts.unopened["name"])["rows"]
    assert empty["studentId"] == accounts.unopened["id"]
    assert empty["progress"] is empty["mainProgress"] is empty["report"] is empty["nextTask"] is None
    assert empty["todos"] == empty["alerts"] == []
    print("R17 HTTP: filtered totals hold on first, second and empty pages, including the student without an advisor", flush=True)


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
        [pending] = [item for item in row["todos"] if item["id"] == request_id]
        assert pending["kind"] == "deadline_change" and pending["taskId"] == task["id"]

    accepted = JOURNALS["simultaneous"](lambda actor: actor.request("POST", decision, body, status=(200, 409)),
                                       (mentor, peer))
    assert accepted["task"]["dueDate"] == due
    [event] = [event for event in accepted["timeline"]
               if event.get("deadline", {}).get("requestId") == request_id and event["deadline"]["afterDueDate"] == due]
    assert query(db, f"""SELECT count(*) FROM labtrack.notification
                         WHERE recipient_account_id = '{UUID(student.account_id)}' AND event_id = '{UUID(event['id'])}'""") == "1"
    for actor in (mentor, peer):
        page, row = board_row(actor, student, todo="deadline_change")
        assert page["counts"] == {"people": 1, "items": 1}
        assert request_id not in {item["id"] for item in row["todos"]}
        assert board(actor, name=student.person["name"], attention="overdue")["total"] == 0
    print("R17 HTTP: concurrent deadline decisions returned 200 and 409, with one accepted event and one student receipt", flush=True)
    return accepted["task"]


def check_reassignment(origin, accounts, task):
    admin, old, new = accounts.admin, accounts.advisor.client, accounts.peer.client
    student, other = accounts.student, accounts.other
    task = status(student.client, task, "in_progress")
    files = [REPORTS["upload"](actor, task, purpose, label) for actor, purpose, label in (
        (student.client, "student_material", "r17-private-student"),
        (old, "advisor_reference", "r17-private-advisor"),
    )]
    change_person(admin, student, advisorId=accounts.peer.id)
    _, row = board_row(new, student, todo="deadline_change")
    private = (task["title"], *(path for path, _ in files))

    JOURNALS["Client"](origin).request("GET", "research/board?todo=all", status=401)
    for actor in (admin, student.client, other.client, accounts.secretary.client):
        assert_absent(actor.request("GET", "research/board?todo=all", **FORBIDDEN), *private)
    for path, content in files:
        assert raw_request(new, "GET", path, 200)[0] == content
        assert raw_request(student.client, "GET", path, 200)[0] == content
        raw_request(other.client, "GET", path, 404, code="NOT_FOUND")

    for member, allowed in ((accounts.peer, True), (other, False)):
        admin.request("POST", "session/impersonation", {"targetAccountId": member.account_id})
        try:
            assert admin.request("GET", "session")["effective"]["personId"] == member.id
            if allowed:
                assert board_row(admin, student, todo="deadline_change")[1] == row
            else:
                assert_absent(admin.request("GET", "research/board?todo=all", **FORBIDDEN), *private)
                for path, _ in files:
                    raw_request(admin, "GET", path, 404, code="NOT_FOUND")
        finally:
            admin.request("DELETE", "session/impersonation")
    print("R17 HTTP: board uses effective advisor identity; unrelated and impersonated students cannot read task files", flush=True)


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


def check_multi_student_request(accounts):
    mentor = accounts.peer.client
    members = (accounts.browser, accounts.boundary)
    topic = REPORTS["create_topic"](mentor, accounts.browser, "R17 双学生协作课题")
    REPORTS["add_collaborator"](mentor, topic, accounts.boundary)
    tasks = [create_task(mentor, student, f"R17 批量关联实验 {index}")
             for index, student in enumerate(members, start=1)]
    request = mentor.request("POST", "task-topic-requests", {
        "taskIds": [task["id"] for task in tasks], "topicId": topic["id"],
    }, status=201)
    filters = {"name": "R17", "todo": "task_topic_request", "limit": 1}
    for offset, expected_members in enumerate(([members[0]], [members[1]], [])):
        page = board(mentor, **filters, offset=offset)
        assert [row["studentId"] for row in page["rows"]] == [member.id for member in expected_members]
        assert page["total"] == 2 and page["counts"] == {"people": 2, "items": 1}, page
        for row in page["rows"]:
            assert [(item["kind"], item["id"], item["owner"]) for item in row["todos"]] == [
                ("task_topic_request", request["id"], "advisor"),
            ]
    print("R17 HTTP: a single association request appears for both affected students and counts once across pages", flush=True)
    return request["id"]


def check_no_arrangement(accounts, today):
    mentor = accounts.peer.client
    week = str(today - timedelta(days=today.weekday()))
    for member, updates in (
        (accounts.boundary, {"result": "completed", "reason": "R17 已完成"}),
        (accounts.partial, None),
        (accounts.departing, {"result": "cancelled", "reason": "R17 已取消"}),
        (accounts.race_student, {"deferred": True, "reason": "R17 已暂缓"}),
    ):
        plan = member.client.request("POST", "weekly-items", {
            "weekStart": week, "goal": "R17 曾安排的本周计划",
        }, status=201)
        path = f"weekly-items/{plan['id']}"
        if updates is None:
            next_plan = member.client.request("POST", path + "/carry", {"version": plan["version"]}, status=201)
            assert next_plan["previousId"] == plan["id"] and next_plan["weekStart"] != week
        else:
            changed = member.client.request("PATCH", path, {"version": plan["version"], **updates})
            assert all(changed[field] == value for field, value in updates.items())
        page = board(mentor, name=member.person["name"], attention="no_arrangement")
        assert page["total"] == 1 and [row["studentId"] for row in page["rows"]] == [member.id], (
            f"Inactive weekly plan should not exclude {member.person['name']} from no_arrangement",
            updates or {"carried": True}, page,
        )
        [row] = page["rows"]
        assert row["nextTask"] is None
        assert row["weekPlan"] == {"weekStart": week, "plannedCount": 1, "repeatedCount": 0}

    draft = accounts.browser.client.request("POST", "weekly-items", {
        "weekStart": week, "goal": "R17 仍在执行的本周计划",
    }, status=201)
    assert board(mentor, name=accounts.browser.person["name"], attention="no_arrangement")["total"] == 0
    accounts.browser.client.request("PATCH", f"weekly-items/{draft['id']}", {
        "version": draft["version"], "result": "cancelled", "reason": "R17 测试夹具已结束",
    })
    print("R17 HTTP: completed, carried, cancelled and deferred plans do not count as current arrangements", flush=True)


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
    overdue = check_inbox_items(accounts, today)
    check_paging(accounts, today)
    overdue = check_deadline_race(db, accounts, overdue, today)
    check_reassignment(origin, accounts, overdue)
    check_source_todos(accounts, today)
    check_no_arrangement(accounts, today)
    transfer_id = check_multi_student_request(accounts)
    browser = accounts.browser
    submitted = status(browser.client, create_task(accounts.peer.client, browser, BROWSER_TASK), "pending_review")
    browser_deadline = create_task(accounts.peer.client, browser, BROWSER_DEADLINE)
    open_deadline(browser, browser_deadline, today + timedelta(days=7))
    work = add_work_report(accounts, browser, today)
    return {"studentId": accounts.student.id, "otherId": accounts.other.id, "unopenedId": accounts.unopened["id"],
            "browserId": browser.id, "browserName": browser.person["name"],
            "taskId": submitted["id"], "taskTitle": BROWSER_TASK, "deadlineTaskId": browser_deadline["id"],
            "workDate": work["date"], "today": str(today),
            "transferId": transfer_id, "boundaryId": accounts.boundary.id,
            "boundaryName": accounts.boundary.person["name"]}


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
    for member in (accounts.student, accounts.other, accounts.browser, accounts.alert_next):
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
            assert_absent(digest, PRIVATE_REPORT, PRIVATE_NOTE)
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


def check_latest_report_against_legacy_view(db, accounts, older, newer):
    advisor, person = accounts.advisor, accounts.unopened
    student = UUID(person["id"])
    original = query(db, f"""SELECT started_at FROM labtrack.weekly_report_membership
                              WHERE student_id = '{student}' AND ended_at IS NULL""")
    try:
        query(db, f"""
            UPDATE labtrack.weekly_report_membership
            SET started_at = '{older} 00:00:00+08', ended_at = '{newer} 00:00:00+08'
            WHERE student_id = '{student}' AND ended_at IS NULL;
            INSERT INTO labtrack.weekly_report_membership (student_id, started_at)
            VALUES ('{student}', '{newer} 00:00:01+08');
        """)
        for start, expected_week in ((f"{newer} 00:00:01+08", older), (f"{newer} 00:00:00+08", newer)):
            query(db, f"""UPDATE labtrack.weekly_report_membership SET started_at = '{start}'
                          WHERE student_id = '{student}' AND ended_at IS NULL""")
            baseline = json.loads(query(db, f"""
                SELECT jsonb_build_object(
                    'weekStart', r.week_start, 'state', CASE WHEN r.submitted THEN 'submitted' ELSE 'missing' END,
                    'version', CASE WHEN r.submitted THEN r.version END, 'readAt', seen.read_at
                )
                FROM labtrack.research_required_report r
                LEFT JOIN labtrack.weekly_report_read seen ON seen.report_id = r.id AND seen.version = r.version
                    AND seen.advisor_account_id = '{UUID(advisor.account_id)}'
                WHERE r.student_id = '{student}' AND r.week_start < date_trunc(
                    'week', transaction_timestamp() AT TIME ZONE 'Asia/Shanghai'
                )::date
                ORDER BY r.week_start DESC LIMIT 1
            """))
            page = board(advisor.client, name=person["name"])
            assert page["rows"][0]["report"] == baseline
            assert baseline["weekStart"] == str(expected_week)
            assert board(advisor.client, name=person["name"], offset=10) == {**page, "rows": []}
    finally:
        query(db, f"""
            DELETE FROM labtrack.weekly_report_membership WHERE student_id = '{student}' AND ended_at IS NULL;
            UPDATE labtrack.weekly_report_membership SET started_at = '{original}', ended_at = NULL
            WHERE student_id = '{student}' AND ended_at IS NOT NULL;
        """)
    print("R17 HTTP: board and original report view agree after leaving and rejoining, including Monday midnight and out-of-range page", flush=True)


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
    seen = old.request("GET", path + "/follow-up")
    assert seen == {**alert, "readAt": seen["readAt"]}
    assert datetime.fromisoformat(seen["readAt"]) == datetime.fromisoformat(receipt["readAt"])
    assert new.request("GET", path + "/follow-up")["readAt"] is None
    assert board_row(old, other, attention="missing_report")[0]["counts"] == page["counts"]
    follow_up(old, alert, "snooze", expected=INVALID)
    follow_up(old, alert, "snooze", expected=INVALID, reviewOn=str(today))
    follow_up(new, alert, "snooze", expected=INVALID, reviewOn=str(today + timedelta(days=1)), note="超" * 1001)
    follow_up(old, alert, "review", expected=INVALID, reviewOn=None)
    follow_up(old, alert, "review", expected=INVALID, note=None)
    follow_up(old, alert, "review", expected=INVALID, note=" " * 1001)
    assert old.request("GET", path + "/follow-up") == seen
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
    current = new.request("GET", path + "/follow-up")
    assert current == {**snoozed, "readAt": None}
    _, slim = board_row(new, other, includeAlertHistory="false")
    [summary] = [item for item in slim["alerts"] if item["id"] == alert["id"]]
    assert summary == {**current, "history": []}
    [retained] = [item for item in notices(old) if item["id"] == old_notice["id"]]
    assert retained["source"] is None
    for response in (retained, old.request("GET", source_path(old_notice), **MISSING),
                     old.request("GET", path + "/follow-up", **MISSING),
                     follow_up(old, current, "resolve", expected=MISSING),
                     follow_up(other.client, current, "resolve", expected=FORBIDDEN)):
        assert_absent(response, PRIVATE_NOTE, PRIVATE_REPORT)
    return current, old_notice


def set_review_due(db, alert, today):
    # Place the recorded follow-up on today's Beijing boundary without changing the server clock.
    query(db, f"""UPDATE labtrack.research_alert_followup SET review_on = '{today}'
                  WHERE alert_id = '{UUID(alert['id'])}' AND version = {int(alert['version'])}""")


def restart_during_departure(db, accounts, restart, prepare, week):
    member = accounts.race_student
    member_id, account_id = UUID(member.id), UUID(member.account_id)
    path = f"people/{member.id}"
    version = accounts.admin.request("GET", path)["version"]
    gate_key, gate_slot = 177430286, 17
    waiting = f"""FROM pg_locks
                   WHERE locktype = 'advisory' AND classid = {gate_key} AND objid = {gate_slot}
                     AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"""

    def install_gate():
        prepare()
        at = datetime.combine(week, time.min, BEIJING)
        query(db, f"""
            UPDATE labtrack.weekly_report_membership SET started_at = '{at.isoformat()}'
                WHERE student_id = '{member_id}';
            CREATE TABLE labtrack.r17_delivery_gate (released boolean NOT NULL, member_at_insert boolean);
            INSERT INTO labtrack.r17_delivery_gate (released) VALUES (false);
            CREATE FUNCTION labtrack.r17_hold_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.recipient_account_id = '{account_id}' AND NEW.source_kind = 'weekly_report_reminder'
                    AND EXISTS (SELECT FROM labtrack.research_schedule_event e
                                WHERE e.id = NEW.event_id AND e.kind = 'report_unsubmitted') THEN
                    PERFORM pg_advisory_xact_lock({gate_key}, {gate_slot});
                    UPDATE labtrack.r17_delivery_gate SET member_at_insert = (
                        SELECT in_group FROM labtrack.person WHERE id = '{member_id}'
                    );
                END IF;
                RETURN NEW;
            END $$;
            CREATE TRIGGER r17_hold_delivery BEFORE INSERT ON labtrack.notification
                FOR EACH ROW EXECUTE FUNCTION labtrack.r17_hold_delivery();
        """)
        pool.submit(query, db, f"""
            DO $$
            DECLARE deadline timestamptz := clock_timestamp() + interval '15 seconds';
            BEGIN
                PERFORM pg_advisory_xact_lock({gate_key}, {gate_slot});
                WHILE NOT (SELECT released FROM labtrack.r17_delivery_gate) LOOP
                    IF clock_timestamp() >= deadline THEN RAISE EXCEPTION 'R17 delivery gate timed out'; END IF;
                    PERFORM pg_sleep(0.03);
                END LOOP;
            END $$;
        """)
        wait_for("the test's scheduler gate", lambda: query(db, f"SELECT EXISTS (SELECT {waiting} AND granted)") == "t")

    def departure_order(departure, scheduler):
        if departure.done():
            departure.result()
            return "departure"
        blocked = query(db, f"""SELECT EXISTS (SELECT FROM pg_stat_activity
                                  WHERE {int(scheduler)} = ANY(pg_blocking_pids(pid)))""")
        return "scheduler" if blocked == "t" else None

    with ThreadPoolExecutor(2) as pool:
        try:
            restart(install_gate)
            scheduler = wait_for("the scheduler reaching the pending student receipt",
                                 lambda: query(db, f"SELECT pid {waiting} AND NOT granted"))
            departure = pool.submit(accounts.admin.request, "POST", path + "/departure",
                                    {"version": version, "kind": "graduated"}, status=204)
            order = wait_for("the membership write to commit or wait for the scheduler",
                             lambda: departure_order(departure, scheduler))
            query(db, "UPDATE labtrack.r17_delivery_gate SET released = true")
            departure.result(timeout=8)
            wait_for("the scheduler transaction to leave the delivery gate",
                     lambda: query(db, f"SELECT NOT EXISTS (SELECT {waiting})") == "t")
            result = query(db, f"""SELECT count(*) FROM labtrack.notification n
                                  JOIN labtrack.research_schedule_event e ON e.id = n.event_id
                                  WHERE n.recipient_account_id = '{account_id}' AND e.kind = 'report_unsubmitted'""")
            eligible_at_insert = query(db, "SELECT member_at_insert FROM labtrack.r17_delivery_gate")
            if order == "departure":
                assert result == "0", "the scheduler inserted a receipt after the concurrent departure committed"
            else:
                assert result == "1" and eligible_at_insert == "t", (result, eligible_at_insert)
            assert query(db, f"SELECT in_group FROM labtrack.person WHERE id = '{member_id}'") == "f"
            print(f"R17 scheduler: concurrent departure serialized with report delivery ({order} committed first)", flush=True)
        finally:
            query(db, """
                DO $$ BEGIN
                    IF to_regclass('labtrack.r17_delivery_gate') IS NOT NULL THEN
                        UPDATE labtrack.r17_delivery_gate SET released = true;
                    END IF;
                END $$;
            """)
            query(db, """
                SET lock_timeout = '5s';
                DROP TRIGGER IF EXISTS r17_hold_delivery ON labtrack.notification;
                DROP FUNCTION IF EXISTS labtrack.r17_hold_delivery();
                DROP TABLE IF EXISTS labtrack.r17_delivery_gate;
            """)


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
    _, row = board_row(mentor, other, todo="deadline_change")
    assert row["studentId"] == other.id
    assert not any(item["id"] == alert["id"] for item in row["alerts"]), row["alerts"]
    assert not any(item["kind"] == "missing_report" for item in row["todos"]), row["todos"]
    assert_absent(row, PRIVATE_NOTE, "R17 已复查原始记录", "R17 已完成线下跟进")
    follow_up(mentor, resolved, "resolve", expected={"status": 409, "code": "ALERT_RESOLVED"})
    print("R17 HTTP: first read is idempotent, snooze hides and due review returns, changed advisor sees history, resolve preserves independent work", flush=True)


def check_progress_correction(db, accounts, newer, current):
    member, writer, reader = accounts.boundary, accounts.peer.client, accounts.advisor.client
    change_person(accounts.admin, member, advisorId=accounts.peer.id)
    title = "R17 可纠正归属的主课题"
    TOPICS["set_title"](writer, member, title)
    main = TOPICS["main_topic"](member, title)
    collaboration = REPORTS["create_topic"](writer, member, "R17 可承接原结论的协作课题")
    started = newer - timedelta(days=7)
    for topic in (main, collaboration):
        REPORTS["backdate_topic"](db, topic, started)
    query(db, f"""UPDATE labtrack.research_topic_main SET started_at = '{started} 12:00:00+08'
                  WHERE topic_id = '{UUID(main['id'])}' AND ended_at IS NULL""")
    previous_report = REPORTS["submit_report"](member, newer, progress=[
        {"topicId": main["id"], "conclusion": "R17 主课题先证实对照有效"},
    ])
    current_report = REPORTS["submit_report"](member, current, progress=[
        {"topicId": main["id"], "conclusion": "R17 下一轮发现属于协作课题"},
    ])
    [earlier] = previous_report["progress"]
    [latest] = current_report["progress"]

    def selection(row):
        return tuple((row[field]["id"], row[field]["topicId"], row[field]["conclusion"])
                     for field in ("progress", "mainProgress"))

    original = (latest["id"], main["id"], latest["conclusion"])
    moved = (latest["id"], collaboration["id"], latest["conclusion"])
    fallback = (earlier["id"], main["id"], earlier["conclusion"])
    assert selection(board_row(reader, member)[1]) == (original, original)
    rendezvous = Barrier(2, timeout=5)

    def read_board():
        rendezvous.wait()
        page = board(reader)
        [row] = [row for row in page["rows"] if row["studentId"] == member.id]
        return selection(row)

    def correct():
        rendezvous.wait()
        return writer.request("POST", f"progress/{latest['id']}/corrections", {
            "version": latest["version"], "topicId": collaboration["id"], "valid": True,
            "reason": "R17 复核发现结论应归协作课题",
        })

    with ThreadPoolExecutor(2) as pool:
        reading, correcting = pool.submit(read_board), pool.submit(correct)
        concurrent = reading.result(timeout=8)
        correction = correcting.result(timeout=8)
    assert concurrent in ((original, original), (moved, fallback)), concurrent
    assert (correction["id"], correction["version"], correction["topicId"]) == (
        latest["id"], latest["version"] + 1, collaboration["id"],
    )
    assert selection(board_row(reader, member)[1]) == (moved, fallback)
    [other] = reader.request("GET", f"research/board/{member.id}")["otherTopicProgress"]
    assert (other["topicId"], other["conclusion"], other["weekStart"]) == (
        collaboration["id"], latest["conclusion"], str(current),
    )
    print("R17 HTTP: concurrent board read and correction gave a consistent personal and main snapshot; collaboration shows moved conclusion", flush=True)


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
    assert row["weekPlan"] == {"weekStart": str(current), "plannedCount": 2, "repeatedCount": 1}
    assert [(item["kind"], item["id"]) for item in row["todos"] if item.get("taskId") == data["taskId"]] == [
        ("pending_review", data["taskId"]),
    ]
    [alert] = [item for item in row["alerts"] if item["reason"] == "no_progress"]
    today = date.fromisoformat(data["today"])
    snoozed = follow_up(mentor, alert, "snooze", reviewOn=str(today + timedelta(days=2)), note=PRIVATE_NOTE)
    assert snoozed["state"] == "snoozed"
    assert board(mentor, name=member.person["name"], attention="no_progress")["total"] == 0
    set_review_due(db, snoozed, today)
    for week in (older, newer):
        REPORTS["submit_report"](accounts.alert_next, week, summary=PRIVATE_REPORT)
    _, next_row = board_row(mentor, accounts.alert_next, attention="no_progress")
    [next_alert] = [item for item in next_row["alerts"] if item["reason"] == "no_progress"]
    first_task, next_task = (
        status(target.client, create_task(mentor, target, task_title), "pending_review")
        for target, task_title in ((accounts.student, "R17 筛选后唯一待验收项"), (accounts.other, "R17 下一位待验收项"))
    )
    data.update(browserAlertId=alert["id"], latestConclusion=conclusion, latestDueWeek=str(newer),
                alertNextId=accounts.alert_next.id, alertNextName=accounts.alert_next.person["name"],
                nextAlertId=next_alert["id"],
                singleMatchTaskId=first_task["id"], singleMatchTitle=first_task["title"],
                nextMatchTitle=next_task["title"])
    print("R17 HTTP: latest due report and recent effective conclusion differ from work history, feedback source is protected, linked plans deduplicate", flush=True)


def check_assigned_missing(accounts, data, week):
    old, new = accounts.advisor.client, accounts.peer.client
    endpoint = "reports?" + urlencode({"weekStart": week, "assignedMissing": "true"})
    for actor, expected in ((old, [accounts.partial]), (new, [accounts.student, accounts.other, accounts.partial])):
        response = actor.request("GET", endpoint)
        assert {row["studentId"] for row in response["items"]} == {member.id for member in expected}, response
        assert all(row["missing"] and row["required"] and row["state"] != "submitted" for row in response["items"])
    accounts.browser.client.request("GET", endpoint, **FORBIDDEN)
    accounts.admin.request("GET", endpoint, **FORBIDDEN)
    [digest] = notices(old, "weekly_report_missing", date=str(week))
    data.update(digestId=digest["id"], missingName=accounts.partial.person["name"],
                excludedNames=[member.person["name"] for member in (accounts.student, accounts.other, accounts.browser,
                               accounts.boundary, accounts.alert_next, accounts.departing, accounts.race_student)])
    print("R17 HTTP: missing-report digest selects the current week's assigned and unassigned missing reports", flush=True)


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
    check_latest_report_against_legacy_view(db, accounts, older, newer)
    alert, old_notice = check_snooze(accounts, accounts.other, today, older, newer)
    peer = accounts.peer.client
    [same_event] = notices(peer, "research_alert", id=alert["id"])
    assert peer.request("GET", source_path(same_event)) == same_event["source"]
    [same_digest] = notices(peer, "weekly_report_missing", date=str(newer))
    [same_reminder] = notices(accounts.student.client, "weekly_report_reminder", date=str(newer))
    def prepare_second_restart():
        set_review_due(db, alert, today)
        at = datetime.combine(newer, time.min, BEIJING)
        query(db, f"""UPDATE labtrack.weekly_report_membership SET started_at = '{at.isoformat()}'
                      WHERE student_id = '{UUID(accounts.partial.id)}'""")

    restart_during_departure(db, accounts, restart, prepare_second_restart, newer)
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
    data.update(oldNotificationId=old_notice["id"], newNotificationId=review_due["id"],
                handoffAlertId=alert["id"], handoffNote=PRIVATE_NOTE)
    check_due_review(accounts, alert, today)
    check_progress_correction(db, accounts, newer, current)
    prepare_browser(db, accounts, data, older, newer, current)
    check_assigned_missing(accounts, data, newer)
