"""Advisor board acceptance using the roster, thesis, task, journal and meeting APIs."""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from pathlib import Path
import runpy
from urllib.parse import urlencode
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from host_db import query

meetings = runpy.run_path(str(Path(__file__).resolve().parents[2] / "test-meetings"))
Client = meetings["Client"]
EXPECTED_MIGRATION = 29
PREVIOUS_MIGRATION = 29
BOARD = "research/board"
SAME_NAME = "科研同名学生"
THESIS = "多通道仪器的生效题目"
EARLY_TASK = "待验收的最近到期任务"
LATE_TASK = "需要延期的超期任务"
SHANGHAI = ZoneInfo("Asia/Shanghai")


@dataclass
class Member:
    client: Client
    person: dict
    account_id: str

    @property
    def id(self):
        return self.person["id"]


@dataclass
class Accounts:
    admin: Client
    advisor: Member
    peer: Member
    viewer: Member
    student: Member
    other: Member
    unopened: dict
    unassigned: dict
    departed: dict
    direction: dict
    legacy_scenario: tuple | None = None


def seed(binary, origin):
    admin, _ = meetings["bootstrap_admin"](binary, origin)

    def person(name, kind, **fields):
        return admin.request("POST", "people", {"name": name, "kind": kind, **fields}, status=201)

    def member(record, email):
        client, account_id = meetings["setup_account"](
            admin, origin, record["id"], record["version"], email + "@example.test",
        )
        return Member(client, record, account_id)

    def student(name, email, number, **fields):
        return member(person(
            name, "student", studentNumber=number, phone="13800000000", homeAddress="测试街道",
            **fields,
        ), email)

    advisor = member(person("科研导师甲", "advisor"), "board-advisor")
    peer = member(person("科研导师乙", "advisor"), "board-peer")
    admin.request("PUT", f"admin/accounts/{peer.account_id}/roles/admin?version=1")
    viewer = member(person("科研导师丙", "advisor"), "board-viewer")

    direction = admin.request("POST", "directions", {"name": "科研光学"}, status=201)
    other_direction = admin.request("POST", "directions", {"name": "科研材料"}, status=201)
    matched = {"advisorId": advisor.id, "directionId": direction["id"], "enrollmentMonth": "2025-09"}
    unopened = person(SAME_NAME, "student", degree="bachelor", **matched)
    active = student(SAME_NAME, "board-student", "R01-STUDENT", degree="academic_master", **matched)
    other = student(
        "科研其他学生", "board-other", "R01-OTHER", degree="phd", enrollmentMonth="2026-09",
        advisorId=peer.id, directionId=other_direction["id"],
    )
    departed = person(SAME_NAME, "student", degree="professional_master", **matched)
    admin.request("POST", f"people/{departed['id']}/departure", {
        "version": departed["version"], "kind": "graduated",
    }, status=204)
    unassigned = person("科研未分配学生", "student")
    return Accounts(admin, advisor, peer, viewer, active, other, unopened, unassigned, departed, direction)


def list_board(actor, **filters):
    query = "?" + urlencode(filters) if filters else ""
    return actor.request("GET", BOARD + query)


def save_journal(member, day, blocks):
    path = f"journals/{member.id}/{day}"
    return member.client.request("PUT", path, {
        "revision": member.client.request("GET", path)["revision"], "blocks": blocks,
    })


def paragraph(text):
    return [{"type": "paragraph", "content": [{"type": "text", "text": text}]}]


def journal_sources(accounts, today):
    advisor, student = accounts.advisor.client, accounts.student
    previous = today - timedelta(days=2)
    path = f"journals/{student.id}/{previous}"
    [request] = student.client.request("POST", path + "/requests", {"reason": "补写有效仪器实验"})["requests"]
    advisor.request("POST", path + "/decision", {"requestId": request["id"], "approve": True})
    filled = save_journal(student, previous, paragraph("已保存的有效仪器记录"))
    student.client.request("POST", path + "/finish", {"revision": filled["revision"]})
    assert filled["filled"] is True
    assert save_journal(student, today, paragraph("   "))["filled"] is False
    assert save_journal(accounts.other, today, paragraph("另一人的最新日志"))["filled"] is True
    return previous.isoformat()


def presentation(accounts, presenter, held_date, kind, title, blocks=None, qa=None):
    advisor = accounts.advisor.client
    meeting = advisor.request("POST", "meetings", {
        "heldDate": held_date.isoformat(), "title": title, "attendeeIds": [accounts.advisor.id],
    }, status=201)
    [scheduled] = advisor.request("POST", f"meetings/{meeting['id']}/presentations", {
        "presenterId": presenter.id, "kind": kind,
    }, status=201)["presentations"]
    path = f"presentations/{scheduled['id']}"
    detail = presenter.client.request("GET", path)
    if blocks is not None:
        detail = presenter.client.request("PUT", path + "/body", {
            "version": detail["version"], "blocks": blocks,
        })
    if qa is not None:
        detail = presenter.client.request("POST", path + "/qa", {"question": qa}, status=201)
    assert detail["hasEffectiveMaterial"] is (blocks is not None and bool(blocks[0]["content"][0]["text"].strip()))
    return {"date": held_date.isoformat(), "presentationId": scheduled["id"], "meetingId": meeting["id"]}


def work_source(db, accounts, today):
    text = paragraph("一份有效的工作材料")
    older = presentation(accounts, accounts.student, today - timedelta(days=10), "work", "更早的工作汇报", text)
    latest = presentation(accounts, accounts.student, today - timedelta(days=8), "work", "本人最近的工作汇报", text)
    presentation(accounts, accounts.student, today - timedelta(days=6), "literature", "近期文献汇报", text)
    presentation(accounts, accounts.student, today - timedelta(days=4), "work", "仅排期和问答", paragraph("  "), "尚未汇报？")
    presentation(accounts, accounts.other, today - timedelta(days=3), "work", "其他人的工作汇报", text)
    presentation(accounts, accounts.student, today + timedelta(days=3), "work", "尚未举行的组会", text)
    for report, score in ((older, 5), (latest, 1)):
        actor = accounts.advisor.client
        path = f"presentations/{report['presentationId']}"
        current = actor.request("GET", path)["score"]
        assert actor.request("PUT", path + "/score", {"scoreVersion": current["version"], "score": score})["score"]["value"] == score
    # The scheduling API stores a date but has no input for a legacy held_at.
    # Exercise that stored field when the same-day meeting will remain in the future.
    if datetime.now(SHANGHAI).time() < time(23, 58):
        timed = presentation(accounts, accounts.student, today, "work", "今天稍晚的组会", text)
        meeting_id = UUID(timed["meetingId"])
        query(db, f"""UPDATE labtrack.meeting
            SET held_at = '{datetime.combine(today, time(23, 59, 59), SHANGHAI).isoformat()}'
            WHERE id = '{meeting_id}'""")
        print("Set a meeting with materials for later today in the isolated database", flush=True)
    else:
        print("Skipped same-day future time fixture near Shanghai midnight", flush=True)
    return latest


def add_task(accounts, title, due_date, state):
    advisor, student = accounts.advisor.client, accounts.student
    task = advisor.request("POST", "tasks", {
        "assigneeId": student.id, "title": title, "dueDate": due_date.isoformat(),
    }, status=201)["task"]
    actor = advisor if state == "completed" else student.client
    return actor.request("POST", f"tasks/{task['id']}/status", {
        "version": task["version"], "status": state,
    })["task"]


def assert_forbidden(origin, accounts):
    advisor = accounts.peer.client
    paths = [BOARD, f"{BOARD}/{accounts.student.id}", f"{BOARD}/{accounts.unopened['id']}"]
    for path in paths:
        Client(origin).request("GET", path, status=401)
        for actor in (accounts.admin, accounts.student.client, accounts.other.client):
            actor.request("GET", path, status=403, code="FORBIDDEN")
    assert advisor.request("GET", "session")["effective"]["kind"] == "advisor"
    advisor.request("POST", "session/impersonation", {"targetAccountId": accounts.student.account_id})
    try:
        session = advisor.request("GET", "session")
        assert session["real"]["kind"] == "advisor"
        assert session["effective"]["personId"] == accounts.student.id
        for path in paths:
            advisor.request("GET", path, status=403, code="FORBIDDEN")
    finally:
        advisor.request("DELETE", "session/impersonation")
    assert advisor.request("GET", paths[1])["studentId"] == accounts.student.id
    print("Verified board and detail refusals: anonymous 401, student/admin/effective student 403", flush=True)


def prepare_scenario(db, accounts):
    advisor, student = accounts.advisor.client, accounts.student
    title_path = f"people/{student.id}/thesis"
    advisor.request("PUT", title_path + "-title", {"title": THESIS, "version": 1})
    title_history = student.client.request(
        "POST", title_path + "-requests", {"title": "还未生效的题目"}, status=201,
    )["history"]
    [pending_title] = [entry for entry in title_history if entry["outcome"] == "pending"]

    today = date.fromisoformat(student.client.request("GET", "journals")["today"])
    early = add_task(accounts, EARLY_TASK, today - timedelta(days=3), "pending_review")
    late = add_task(accounts, LATE_TASK, today - timedelta(days=2), "pending_review")
    add_task(accounts, "更早但已经完成的任务", today - timedelta(days=5), "completed")
    def request_deadline_change(member, task):
        return member.client.request("POST", f"tasks/{task['id']}/deadline-requests", {
            "version": task["version"], "requestedDueDate": (today + timedelta(days=9)).isoformat(),
            "note": "等待仪器校准",
        }, status=201)

    for task in (early, late):
        request_deadline_change(student, task)

    task = advisor.request("POST", "tasks", {
        "assigneeId": accounts.other.id, "title": "先申请改期再完成", "dueDate": (today - timedelta(days=4)).isoformat(),
    }, status=201)["task"]
    pending = request_deadline_change(accounts.other, task)
    finished = advisor.request("POST", f"tasks/{task['id']}/status", {
        "version": pending["task"]["version"], "status": "completed",
    })
    assert finished["pendingDeadlineRequest"]["id"] == pending["pendingDeadlineRequest"]["id"]
    completed_change = {
        "taskId": task["id"], "title": task["title"], "dueDate": task["dueDate"],
        "status": "completed", "overdue": False, "deadlineChangePending": True,
    }

    undated = []
    for member, title in ((student, "无期限的未结任务"), (accounts.other, "只有无期限任务的学生")):
        task = advisor.request("POST", "tasks", {"assigneeId": member.id, "title": title}, status=201)["task"]
        undated.append({
            "taskId": task["id"], "title": title, "dueDate": None, "status": "not_started",
            "overdue": False, "deadlineChangePending": False,
        })
    journal = journal_sources(accounts, today)
    work = work_source(db, accounts, today)
    return early, late, undated, completed_change, journal, work, pending_title


def prepare_previous(db, _origin, accounts):
    accounts.legacy_scenario = prepare_scenario(db, accounts)
    early, _, _, _, journal, _, _ = accounts.legacy_scenario

    def verify():
        student = accounts.student.client
        task = student.request("GET", f"tasks/{early['id']}")["task"]
        assert task["title"] == early["title"] and task["dueDate"] == early["dueDate"]
        entry = student.request("GET", f"journals/{accounts.student.id}/{journal}")
        assert entry["filled"] is True

    return verify


def test_r01(db, origin, accounts):
    advisor, student = accounts.advisor.client, accounts.student
    early, late, undated, completed_change, journal, work, pending_title = (
        accounts.legacy_scenario or prepare_scenario(db, accounts)
    )
    filters = {
        "name": SAME_NAME, "advisorId": accounts.advisor.id, "directionId": accounts.direction["id"],
        "year": 2025, "mine": "true",
    }
    # This real advisor read is the first workbench assertion to fail on the baseline.
    page = list_board(advisor, **filters)
    rows = page["rows"]
    assert {row["studentId"] for row in rows} == {student.id, accounts.unopened["id"]}
    assert page["total"] == len(rows) == 2
    assert all(row["name"] == SAME_NAME and row["enrollmentYear"] == 2025 for row in rows)
    unopened, active = rows
    assert unopened["studentId"] == accounts.unopened["id"]
    for field in ("thesisTitle", "nextTask", "lastJournalDate", "lastWorkDate"):
        assert unopened[field] is None, unopened
    expected_tasks = [
        {"taskId": task["id"], "title": task["title"], "dueDate": task["dueDate"],
         "status": "pending_review", "overdue": True, "deadlineChangePending": True}
        for task in (early, late)
    ]
    assert active["thesisTitle"] == THESIS
    assert active["nextTask"] == expected_tasks[0]
    assert active["lastJournalDate"] == journal and active["lastWorkDate"] == work["date"]
    assert unopened["taskCounts"] == {"pendingReview": 0, "deadlineChange": 0, "overdue": 0}
    assert active["taskCounts"] == {"pendingReview": 2, "deadlineChange": 2, "overdue": 2}
    [title_todo] = [item for item in active["todos"] if item["kind"] == "thesis_request"]
    assert (title_todo["id"], title_todo["owner"]) == (pending_title["id"], "advisor")
    assert page["counts"] == {"people": 1, "items": 7}
    for offset, row in enumerate(rows):
        paged = list_board(advisor, **filters, offset=offset, limit=1)
        assert paged == {**page, "rows": [row]}
    assert list_board(advisor, **filters, offset=2, limit=1) == {**page, "rows": []}
    for wrong_filter in ({"name": "没有同名"}, {"advisorId": accounts.peer.id}, {"directionId": accounts.other.person["directionId"]}, {"year": 2026}):
        assert list_board(advisor, **{**filters, **wrong_filter})["total"] == 0
    assert list_board(advisor, mine="true")["rows"] == rows
    full = list_board(advisor)
    assert [row["studentId"] for row in full["rows"]] == [
        accounts.other.id, accounts.unopened["id"], student.id, accounts.unassigned["id"],
    ]
    assert full["total"] == 4
    assert full["rows"][0]["nextTask"] == undated[1]
    assert full["rows"][0]["taskCounts"] == {"pendingReview": 0, "deadlineChange": 1, "overdue": 0}
    assert full["counts"] == {"people": 2, "items": 8}
    other = advisor.request("GET", f"{BOARD}/{accounts.other.id}")
    assert other["tasks"] == [undated[1]] and other["completedDeadlineChanges"] == [completed_change]
    # The advising teacher and the advisor who also has admin rights see the application.
    assert list_board(accounts.peer.client)["rows"] == full["rows"]
    other_advisor = list_board(accounts.viewer.client)
    visible_rows = [
        {**row, "todos": [item for item in row["todos"] if item["kind"] != "thesis_request"]}
        for row in full["rows"]
    ]
    assert other_advisor == {**full, "rows": visible_rows, "counts": {"people": 2, "items": 7}}
    assert pending_title["proposedTitle"] not in str(other_advisor)
    assert list_board(accounts.peer.client, mine="true")["total"] == 1
    assert list_board(advisor, name="科研同名")["rows"] == rows

    detail = advisor.request("GET", f"{BOARD}/{student.id}")
    assert detail == {
        "studentId": student.id, "tasks": [*expected_tasks, undated[0]], "completedDeadlineChanges": [],
        "sources": {"journal": {"date": journal}, "workPresentation": work}, "otherTopicProgress": [],
    }
    for person in (accounts.unopened, accounts.unassigned):
        empty = advisor.request("GET", f"{BOARD}/{person['id']}")
        assert empty == {
            "studentId": person["id"], "tasks": [], "completedDeadlineChanges": [],
            "sources": {"journal": None, "workPresentation": None}, "otherTopicProgress": [],
        }
    for person_id in (accounts.departed["id"], accounts.advisor.id, uuid4()):
        advisor.request("GET", f"{BOARD}/{person_id}", status=404, code="NOT_FOUND")
    for payload in (full, page, detail):
        assert "score" not in str(payload).lower() and "rank" not in str(payload).lower()
    for malformed in ("offset=-1", "limit=0", "limit=101", "year=0", "mine=invalid", "advisorId=invalid"):
        advisor.request("GET", BOARD + "?" + malformed, status=422, code="INVALID_FIELDS")
    advisor.request("GET", BOARD + "/invalid", status=422, code="INVALID_FIELDS")
    assert_forbidden(origin, accounts)
    print("Verified roster order and paging, distinct counts, current thesis/task flags, and owned journal/work sources", flush=True)
    return {
        "name": SAME_NAME, "advisorName": accounts.advisor.person["name"], "advisorId": accounts.advisor.id,
        "direction": accounts.direction["name"], "directionId": accounts.direction["id"],
        "studentId": student.id, "unopenedId": accounts.unopened["id"], "unassignedId": accounts.unassigned["id"],
        "year": 2025, "taskId": early["id"], "taskTitle": early["title"], "otherTaskTitle": late["title"],
        "thesisTitle": THESIS, "journalDate": journal, "workDate": work["date"],
        "presentationId": work["presentationId"],
        "otherStudentId": accounts.other.id, "completedTaskId": completed_change["taskId"],
        "completedTaskTitle": completed_change["title"],
    }
