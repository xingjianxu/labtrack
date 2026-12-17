"""Check task confirmation and delivery history through the isolated HTTP API."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import runpy
from threading import Barrier
from uuid import UUID
from zoneinfo import ZoneInfo

from host_db import query


EXPECTED_MIGRATION = 31
TASK_ZONE = ZoneInfo(os.environ.get("LABTRACK_TASK_TIME_ZONE", "Asia/Shanghai"))
MATERIALS = runpy.run_path(str(Path(__file__).resolve().parents[2] / "test-task-materials"))

# The research runner loads this module before starting the isolated server.
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps({
    "task.student_material": {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]},
})


def create(actor, title, **fields):
    return actor.request("POST", "tasks", {"title": title, **fields}, status=201)


def path(detail):
    return f"tasks/{detail['task']['id']}"


def detail(actor, task):
    return actor.request("GET", path(task))


def status(actor, task, state, *, fields=None, **expected):
    return actor.request("POST", path(task) + "/status", {
        "version": task["task"]["version"], "status": state, **(fields or {}),
    }, **expected)


def blocks(text):
    return [{"type": "paragraph", "content": [{"type": "text", "text": text}]}]


def log(actor, task, text):
    return actor.request("POST", path(task) + "/logs", {"blocks": blocks(text)}, status=201)


def item(task, decision, **fields):
    return {"taskId": task["task"]["id"], "version": task["task"]["version"],
            "decision": decision, **fields}


def decide(actor, *items, **expected):
    return actor.request("POST", "tasks/confirmations", {"items": items}, **expected)


def receipts(accounts):
    return [actor.request("GET", "notifications") for actor in (
        accounts.student.client, accounts.other.client, accounts.advisor.client,
        accounts.peer.client, accounts.admin,
    )]


def local_day(timestamp):
    return datetime.fromisoformat(timestamp).astimezone(TASK_ZONE).date()


def simulate_next_day(db, submitted):
    # Move the task's history and deadline to the prior local day. Keep on_time as written by POST.
    task_id = UUID(submitted["task"]["id"])
    query(db, f"""
        BEGIN;
        UPDATE labtrack.task SET due_date=due_date-1, original_due_date=original_due_date-1,
            updated_at=updated_at-interval '1 day' WHERE id='{task_id}';
        UPDATE labtrack.task_event SET occurred_at=occurred_at-interval '1 day' WHERE task_id='{task_id}';
        UPDATE labtrack.task_submission SET due_at_submission=due_at_submission-1,
            submitted_at=submitted_at-interval '1 day' WHERE task_id='{task_id}';
        COMMIT;
    """)


def check_combined_decision(db, accounts, today):
    student = accounts.student.client
    advisor = accounts.advisor.client
    task = create(student, "当日交付、次日验收", dueDate=today.isoformat(), expectedOutcome="对比实验报告")
    assert task["task"]["expectedOutcome"] == "对比实验报告"
    assert task["task"]["originalDueDate"] == task["task"]["dueDate"] == today.isoformat()
    assert task["task"]["dueToday"] and not task["task"]["overdue"]
    started = status(student, task, "in_progress")
    assert started["task"]["status"] == "in_progress"
    log(student, task, "今日已完成实验")
    submitted = status(student, detail(student, task), "pending_review")
    assert submitted["task"]["status"] == "pending_review"
    assert submitted["task"].get("confirmation") == "pending", "student submission must stay pending confirmation"
    [first] = submitted["submissions"]
    assert first["onTime"] is True and first["acceptedAt"] is None
    assert first["dueAtSubmission"] == today.isoformat() and local_day(first["submittedAt"]) == today
    assert first["submittedAt"] == submitted["timeline"][-1]["occurredAt"]

    normal_review = detail(advisor, task)
    assert "completed" not in normal_review["task"]["permissions"]["transitions"]
    approve = item(submitted, "confirm_and_accept", note="对照完整，同意验收")
    before = receipts(accounts)
    status(advisor, submitted, "completed", status=409, code="TASK_CONFIRMATION_REQUIRED")
    for actor in (student, accounts.other.client, accounts.secretary.client, accounts.admin):
        decide(actor, approve, status=403, code="FORBIDDEN")
    decide(advisor, {**approve, "version": approve["version"] - 1}, status=409, code="STALE_VERSION")
    assert detail(advisor, task) == normal_review and receipts(accounts) == before

    simulate_next_day(db, submitted)
    [waiting] = detail(advisor, task)["submissions"]
    yesterday = today - timedelta(days=1)
    assert waiting["dueAtSubmission"] == yesterday.isoformat()
    assert local_day(waiting["submittedAt"]) == yesterday and waiting["onTime"] is True
    assert waiting["acceptedAt"] is None
    [done] = decide(advisor, approve)
    assert done["task"]["confirmation"] == "confirmed" and done["task"]["status"] == "completed"
    assert done["submissions"] == [{**waiting, "acceptedAt": done["task"]["completedAt"]}]
    confirmed, accepted = done["timeline"][-2:]
    assert confirmed["kind"] == "confirmed" and confirmed["note"] == approve["note"]
    assert confirmed["beforeStatus"] == confirmed["afterStatus"] == "pending_review"
    assert accepted["kind"] == "status_changed" and accepted["afterStatus"] == "completed"
    assert confirmed["id"] != accepted["id"]
    assert confirmed["actor"]["id"] == accepted["actor"]["id"] == accounts.advisor.id
    assert local_day(accepted["occurredAt"]) == today
    after = receipts(accounts)
    assert after[0]["unreadCount"] > before[0]["unreadCount"]
    assert decide(advisor, approve, status=409)["code"] in {"STALE_VERSION", "TASK_CONFIRMATION_RESOLVED"}
    decide(advisor, item(done, "confirm_and_accept"), status=409, code="TASK_CONFIRMATION_RESOLVED")
    assert detail(advisor, task) == done and receipts(accounts) == after


def check_resubmissions(db, accounts, today):
    student = accounts.student.client
    advisor = accounts.advisor.client
    task = create(student, "退回、改期与重交", dueDate=today.isoformat())
    first = status(student, task, "pending_review")
    assert first["submissions"][0]["onTime"] is True
    simulate_next_day(db, first)
    [early] = detail(student, task)["submissions"]
    returned = status(advisor, first, "returned", fields={"note": "请补齐对照"})
    assert returned["submissions"] == [early] and returned["timeline"][-1]["note"] == "请补齐对照"

    second = status(student, returned, "pending_review")
    early, late = second["submissions"]
    assert early["onTime"] is True and late["onTime"] is False
    assert late["dueAtSubmission"] == early["dueAtSubmission"] == (today - timedelta(days=1)).isoformat()
    assert local_day(late["submittedAt"]) == today
    withdrawn = status(student, second, "in_progress")
    assert withdrawn["submissions"] == [early, late]
    decide(advisor, item(withdrawn, "confirm_and_accept"), status=409, code="TASK_SUBMISSION_REQUIRED")

    tomorrow = (today + timedelta(days=1)).isoformat()
    requests = path(task) + "/deadline-requests"
    requested = student.request("POST", requests, {
        "version": withdrawn["task"]["version"], "requestedDueDate": tomorrow, "note": "复测新对照",
    }, status=201)
    request_id = requested["pendingDeadlineRequest"]["id"]
    rescheduled = advisor.request("POST", f"{requests}/{request_id}/decision", {
        "version": requested["task"]["version"], "outcome": "approved",
    })
    assert rescheduled["task"]["dueDate"] == tomorrow
    assert rescheduled["task"]["originalDueDate"] == early["dueAtSubmission"]
    assert rescheduled["submissions"] == [early, late]
    third = status(student, rescheduled, "pending_review")
    assert third["submissions"][:2] == [early, late]
    latest = third["submissions"][-1]
    assert latest["dueAtSubmission"] == tomorrow and latest["onTime"] is True

    [confirmed] = decide(advisor, item(third, "confirm"))
    assert confirmed["task"]["status"] == "pending_review" and confirmed["task"]["confirmation"] == "confirmed"
    assert confirmed["submissions"] == [early, late, latest]
    completed = status(advisor, confirmed, "completed")
    assert completed["submissions"] == [early, late, {**latest, "acceptedAt": completed["task"]["completedAt"]}]


def check_batch(accounts, today):
    advisor = accounts.advisor.client
    student = accounts.student.client
    assigned = create(advisor, "导师直接交办", assigneeId=accounts.student.id)
    assert assigned["task"]["confirmation"] == "confirmed" and assigned["submissions"] == []
    assert assigned["task"]["originalDueDate"] is None and assigned["task"]["dueDate"] is None
    assert assigned["task"]["expectedOutcome"] == ""

    ready = status(student, create(student, "无截止日交付"), "pending_review")
    [without_date] = ready["submissions"]
    assert without_date["dueAtSubmission"] is None and without_date["onTime"] is None
    not_started = create(student, "先确认后开始", dueDate=(today + timedelta(days=1)).isoformat())
    first, second = sorted((ready, not_started), key=lambda task: task["task"]["id"])
    batch = [item(first, "confirm"), item(second, "confirm")]
    before = receipts(accounts)
    decide(advisor, status=422, code="INVALID_FIELDS")
    decide(advisor, batch[0], batch[0], status=422, code="INVALID_FIELDS")
    decide(advisor, batch[0], {**batch[1], "version": batch[1]["version"] + 1}, status=409, code="STALE_VERSION")
    assert detail(student, ready) == ready and detail(student, not_started) == not_started
    assert receipts(accounts) == before

    decisions = (item(not_started, "confirm"), item(ready, "confirm_and_accept"))
    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": accounts.advisor.account_id})
    try:
        plain, done = decide(accounts.admin, *decisions)
    finally:
        accounts.admin.request("DELETE", "session/impersonation")
    assert [task["task"]["id"] for task in (plain, done)] == [decision["taskId"] for decision in decisions]
    assert plain["task"]["status"] == "not_started" and plain["task"]["confirmation"] == "confirmed"
    assert plain["timeline"][-1]["actor"]["id"] == accounts.advisor.id
    assert done["task"]["status"] == "completed" and done["task"]["confirmation"] == "confirmed"
    assert done["submissions"] == [{**without_date, "acceptedAt": done["task"]["completedAt"]}]

    overlapping = [create(student, f"并发确认任务 {number}") for number in (1, 2)]
    items = [item(task, "confirm") for task in overlapping]
    start = Barrier(2, timeout=5)
    before_unread = student.request("GET", "notifications")["unreadCount"]

    def concurrent_batch(actor, choices):
        start.wait()
        result = decide(actor, *choices, status=(200, 409))
        return actor.status, result

    with ThreadPoolExecutor(max_workers=2) as workers:
        left = workers.submit(concurrent_batch, advisor, items)
        right = workers.submit(concurrent_batch, accounts.peer.client, items[::-1])
        results = dict((left.result(), right.result()))
    assert set(results) == {200, 409} and results[409]["code"] == "STALE_VERSION"
    assert student.request("GET", "notifications")["unreadCount"] == before_unread + 2
    for original in overlapping:
        latest = detail(student, original)
        assert [event["kind"] for event in latest["timeline"]] == ["created", "confirmed"]


def check_decline(accounts, today):
    student = accounts.other.client
    outsider = accounts.student.client
    advisor = accounts.advisor.client
    task = create(student, "不采纳后保留材料", dueDate=(today - timedelta(days=1)).isoformat())
    status(student, task, "in_progress")
    progress = log(student, task, "受限的进度正文")
    task_id = task["task"]["id"]
    files = f"/api/file-owners/task/{task_id}/student_material/files"
    content = MATERIALS["fixture_pdf"]("R03 private attachment")
    raw_request = MATERIALS["raw_request"]
    uploaded, _ = raw_request(student, "POST", files + "?filename=declined.pdf", 201, content)
    file_url = f"/api/files/{json.loads(uploaded)['id']}"
    submitted = status(student, detail(student, task), "pending_review")
    submitted = student.request("POST", path(task) + "/deadline-requests", {
        "version": submitted["task"]["version"], "requestedDueDate": today.isoformat(),
        "note": "仍需保留已经提交的改期申请",
    }, status=201)

    board_path = f"research/board/{accounts.other.id}"

    def board_row():
        return next(row for row in advisor.request("GET", "research/board")["rows"]
                    if row["studentId"] == accounts.other.id)

    before_board = board_row()
    assert before_board["nextTask"]["taskId"] == task_id
    assert before_board["taskCounts"]["overdue"] == before_board["taskCounts"]["pendingReview"] == 1
    assert task_id in {row["taskId"] for row in advisor.request("GET", board_path)["tasks"]}

    before = receipts(accounts)
    decide(advisor, item(submitted, "decline", note="   "), status=422, code="INVALID_FIELDS")
    assert detail(student, task) == submitted and receipts(accounts) == before
    [declined] = decide(advisor, item(submitted, "decline", note="与既有对照重复"))
    assert declined["task"]["confirmation"] == "declined" and declined["task"]["status"] == submitted["task"]["status"]
    assert declined["task"]["dueDate"] == submitted["task"]["dueDate"]
    assert not declined["task"]["overdue"] and not declined["task"]["dueToday"]
    assert declined["submissions"] == submitted["submissions"]
    assert declined["pendingDeadlineRequest"] == submitted["pendingDeadlineRequest"]
    assert declined["pendingDeadlineRequest"]["id"] in {todo.get("requestId") for todo in advisor.request("GET", "todos")}
    event = declined["timeline"][-1]
    assert event["kind"] == "declined" and event["note"] == "与既有对照重复"
    assert receipts(accounts)[1]["unreadCount"] > before[1]["unreadCount"]
    status(student, declined, "in_progress", status=409, code="TASK_DECLINED")
    status(advisor, declined, "completed", status=409, code="TASK_DECLINED")
    after_board = board_row()
    assert after_board["nextTask"] is None or after_board["nextTask"]["taskId"] != task_id
    assert after_board["taskCounts"]["overdue"] == after_board["taskCounts"]["pendingReview"] == 0
    assert after_board["taskCounts"]["deadlineChange"] == before_board["taskCounts"]["deadlineChange"] == 1
    board_detail = advisor.request("GET", board_path)
    assert task_id not in {row["taskId"] for row in board_detail["tasks"]}
    [request] = board_detail["completedDeadlineChanges"]
    assert request["taskId"] == task_id and request["deadlineChangePending"] and not request["overdue"]

    history = f"{path(task)}/logs/{progress['id']}/versions"
    for actor in (student, advisor):
        assert actor.request("GET", history)[0]["blocks"] == blocks("受限的进度正文")
        assert raw_request(actor, "GET", file_url, 200)[0] == content
    for uri in (path(task), path(task) + "/materials", history):
        outsider.request("GET", uri, status=404, code="NOT_FOUND")
    raw_request(outsider, "GET", file_url, 404, code="NOT_FOUND")
    assert task_id not in {row["id"] for row in outsider.request("GET", "tasks")}

    journal_date = student.request("GET", "journals")["today"]
    journal = f"journals/{accounts.other.id}/{journal_date}"
    student.request("PUT", journal, {"revision": 0, "blocks": blocks("私人实验记录")})
    outsider.request("GET", journal, status=404)
    accounts.admin.request("GET", journal, status=403)
    return {"path": "/" + path(task), "file": file_url}


def prepare_previous(_db, _origin, accounts):
    student = accounts.student.client
    advisor = accounts.advisor.client

    def request_deadline(task, requested_due):
        return student.request("POST", path(task) + "/deadline-requests", {
            "version": task["task"]["version"], "requestedDueDate": requested_due,
            "note": "旧版改期记录",
        }, status=201)

    def edit_deadline(task, due_date):
        return advisor.request("PATCH", path(task), {
            "version": task["task"]["version"], "dueDate": due_date,
        })

    old = create(student, "旧版已验收的学生自建任务", dueDate="2020-03-01")
    submitted = status(student, old, "pending_review")
    requests = path(old) + "/deadline-requests"
    requested = request_deadline(submitted, "2020-03-08")
    request_id = requested["pendingDeadlineRequest"]["id"]
    rescheduled = advisor.request("POST", f"{requests}/{request_id}/decision", {
        "version": requested["task"]["version"], "outcome": "approved",
    })
    completed = status(advisor, rescheduled, "completed")

    unchanged = create(student, "旧版截止日从未更改", dueDate="2020-04-01")
    unchanged = status(student, unchanged, "pending_review")

    known = create(student, "旧版先申请再直接改期", dueDate="2020-05-01")
    requested_before_edit = request_deadline(known, "2020-05-08")
    known_submission = status(student, requested_before_edit, "pending_review")
    edited_known = edit_deadline(known_submission, "2020-05-15")

    uncertain = create(student, "旧版两次直接改期中途提交", dueDate="2020-06-01")
    uncertain = edit_deadline(uncertain, "2020-06-08")
    uncertain_submission = status(student, uncertain, "pending_review")
    edited_uncertain = edit_deadline(uncertain_submission, "2020-06-15")

    assigned = create(advisor, "旧版无学生提交证据的任务", assigneeId=accounts.student.id)
    edited = edit_deadline(assigned, "2020-07-08")
    manager_submitted = status(advisor, edited, "pending_review")
    manager_completed = status(advisor, manager_submitted, "completed")
    before = receipts(accounts)

    def verify():
        assert receipts(accounts) == before, "upgrading existing tasks must not send notifications"
        for record, original_due, submit_action, submission_due in (
            (completed, "2020-03-01", submitted, "2020-03-01"),
            (unchanged, "2020-04-01", unchanged, "2020-04-01"),
            (edited_known, "2020-05-01", known_submission, "2020-05-01"),
            (edited_uncertain, None, uncertain_submission, None),
            (manager_completed, None, None, None),
        ):
            current = detail(student, record)
            for field in ("id", "status", "dueDate", "version", "completedAt", "title", "assignee"):
                assert current["task"][field] == record["task"][field], field
            assert current["task"]["confirmation"] == "confirmed"
            assert current["task"]["originalDueDate"] == original_due, record["task"]["title"]
            assert current["timeline"] == record["timeline"]
            accounts.other.client.request("GET", path(record), status=404, code="NOT_FOUND")
            if submit_action is None:
                assert current["submissions"] == []
                continue
            [legacy] = current["submissions"]
            assert legacy["submittedAt"] == submit_action["timeline"][-1]["occurredAt"]
            assert legacy["acceptedAt"] == record["task"]["completedAt"]
            assert legacy["dueAtSubmission"] == submission_due, record["task"]["title"]
            assert legacy["onTime"] is None, record["task"]["title"]

    return verify


def test_r03(db, _origin, accounts):
    today = datetime.now(TASK_ZONE).date()
    check_combined_decision(db, accounts, today)
    check_resubmissions(db, accounts, today)
    check_batch(accounts, today)
    declined = check_decline(accounts, today)
    student = accounts.student.client
    due_today = create(student, "浏览器批量今日任务", dueDate=today.isoformat())
    overdue = create(student, "浏览器批量超期任务", dueDate=(today - timedelta(days=1)).isoformat())
    return {"today": today.isoformat(), "declined": declined, "batch": [
        task["task"]["title"] for task in (due_today, overdue)
    ]}
