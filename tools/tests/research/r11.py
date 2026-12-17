"""Exercise personal weekly reports through the leased server and browser."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import json
import os
from random import Random
from pathlib import Path
import runpy
from threading import Barrier
from urllib.parse import urlencode
from uuid import UUID

from host_db import query


EXPECTED_MIGRATION = 38
MISSING = {"status": 404, "code": "NOT_FOUND"}
FORBIDDEN = {"status": 403, "code": "FORBIDDEN"}
TOOLS = Path(__file__).resolve().parents[2]
MATERIALS = runpy.run_path(str(TOOLS / "test-task-materials"))
raw_request = MATERIALS["raw_request"]
document = MATERIALS["document"]

JOURNAL_BODY = "R11 两项任务共用的私密实验日志：记录了独立测量误差"
SUMMARY = "R11 个人周报手填总结：本周已完成双路径校准"
DIFFICULTIES = "R11 个人困难：样品数量不足"
PLAN_GOAL = "R11 次周计划：增加一组温度采样"
PLAN_RESULT = "R11 原周计划结果：已记录全部初始读数"
NEXT_GOAL = "R11 提交时的结构化计划：更换探头再验证"
NO_NEXT_PLAN = "R11 下周外出采样，暂未安排新增计划"
TASK_A_TITLE = "R11 甲课题任务：验证第一条曲线"
TASK_B_TITLE = "R11 乙课题任务：验证第二条曲线"
LOG_A_TEXT = "R11 甲课题进展原文：对照批次曲线稳定"
LOG_B_TEXT = "R11 乙课题进展原文：第二套设备漂移超出上限"
RESULT_A = "R11 已验证第一条曲线的基线误差"
RESULT_B = "R11 已确认第二套设备需要维修"
GUIDANCE_QUESTION = "R11 私密求助：如何复核第二套设备标定？"

# The test runner loads the file before starting either version of the leased server.
file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
for purpose in ("student_material", "advisor_reference"):
    file_policies[f"task.{purpose}"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)


def week_of(day):
    return day - timedelta(days=day.weekday())


def report_path(student, week):
    return f"reports/{student.id}/{week}"


def listing(actor, week=None, student=None, **expectation):
    filters = {name: value for name, value in (("weekStart", week), ("studentId", student.id if student else None))
               if value is not None}
    return actor.request("GET", "reports" + ("?" + urlencode(filters) if filters else ""), **expectation)


def task_path(task):
    return f"tasks/{task['id']}"


def create_topic(advisor, student, title):
    return advisor.request("POST", "topics", {"ownerId": student.id, "title": title}, status=201)


def create_task(advisor, student, title, **fields):
    task = advisor.request("POST", "tasks", {"assigneeId": student.id, "title": title, **fields},
                           status=201)["task"]
    started = student.client.request("POST", task_path(task) + "/status", {
        "version": task["version"], "status": "in_progress",
    })
    return started["task"]


def change_membership(advisor, topic, student, action, **fields):
    path = f"topics/{topic['id']}/members"
    body = {"action": action, "studentId": student.id}
    preview = advisor.request("POST", path + "/preview", body)
    return advisor.request("POST", path, {**body, "scopeVersion": preview["scopeVersion"], **fields})


def add_log(actor, task, text, file_paths=()):
    blocks = document(text) + [{"type": "file", "props": {"url": path}} for path in file_paths]
    return actor.request("POST", task_path(task) + "/logs", {"blocks": blocks}, status=201)


def upload(actor, task, purpose, label):
    payload = MATERIALS["fixture_pdf"](label)
    target = f"/api/file-owners/task/{task['id']}/{purpose}/files?filename={label}.pdf"
    body, _ = raw_request(actor, "POST", target, 201, payload)
    file = json.loads(body)
    assert file["filename"] == label + ".pdf"
    return f"/api/files/{file['id']}", payload


def write_journal(accounts, member, day, text, tasks):
    path = f"journals/{member.id}/{day}"
    student = member.client
    before = student.request("GET", path)
    historical = day < date.fromisoformat(student.request("GET", "journals")["today"])
    if historical:
        review = student.request("POST", path + "/requests", {"reason": "补录跨周周报夹具的实验观察"})
        before = accounts.advisor.client.request("POST", path + "/decision", {
            "requestId": review["requests"][-1]["id"], "approve": True,
        })
    saved = student.request("PUT", path, {"revision": before["revision"], "blocks": document(text)})
    linked = student.request("PUT", path + "/tasks", {
        "revision": saved["revision"], "taskIds": [task["id"] for task in tasks],
    })
    if historical:
        student.request("POST", path + "/finish", {"revision": linked["revision"]})
    return path


def create_plan(actor, week, task=None, goal=PLAN_GOAL):
    fields = {"taskId": task["id"]} if task else {}
    return actor.request("POST", "weekly-items", {"weekStart": str(week), "goal": goal, **fields}, status=201)


def plan_list(actor, week):
    return actor.request("GET", "weekly-items?" + urlencode({"weekStart": week}))


def assert_absent(result, *private_values):
    serialized = json.dumps(result, ensure_ascii=False)
    for value in private_values:
        assert value not in serialized, f"unexpected private value in response: {value}"


def task_records(report, task):
    return [row for row in report["tasks"] if row["taskId"] == task["id"]]


def backdate_task(db, task, instant):
    task_id = UUID(task["id"])
    query(db, f"""
        BEGIN;
        UPDATE labtrack.task_event SET occurred_at = '{instant}'::timestamptz WHERE task_id = '{task_id}';
        UPDATE labtrack.task_topic_period SET started_at = '{instant}'::timestamptz WHERE task_id = '{task_id}';
        UPDATE labtrack.task_log SET created_at = '{instant}'::timestamptz,
             updated_at = '{instant}'::timestamptz WHERE task_id = '{task_id}';
        UPDATE labtrack.task_log_version SET saved_at = '{instant}'::timestamptz
             WHERE log_id IN (SELECT id FROM labtrack.task_log WHERE task_id = '{task_id}');
        COMMIT;
    """)


def earlier_membership(db, student, day):
    student_id = UUID(student.id)
    query(db, f"""
        UPDATE labtrack.weekly_report_membership SET started_at = '{day} 12:00:00+08'::timestamptz
        WHERE student_id = '{student_id}' AND ended_at IS NULL
    """)


def prepare_previous(_db, _origin, accounts):
    advisor = accounts.advisor.client
    member = accounts.other
    student = member.client
    today = date.fromisoformat(student.request("GET", "journals")["today"])
    week = week_of(today)
    task = create_task(advisor, member, "R11 升级前已交办的任务", dueDate=str(week + timedelta(days=6)))
    student_file = upload(student, task, "student_material", "r11-prior-student")
    advisor_file = upload(advisor, task, "advisor_reference", "r11-prior-advisor")
    log = add_log(student, task, "R11 升级前原始任务日志与参考材料", [student_file[0]])
    journal = write_journal(accounts, member, today, "R11 升级前私人实验日志", [task])
    plan = create_plan(student, week, task, "R11 升级前原始周目标")
    paths = [task_path(task), task_path(task) + "/materials", journal, journal + "/tasks"]
    before = {path: student.request("GET", path) for path in paths}

    def verify():
        for path, expected in before.items():
            assert student.request("GET", path) == expected, f"upgrade changed data at {path}"
        for file_path, content in (student_file, advisor_file):
            assert raw_request(student, "GET", file_path, 200)[0] == content
            raw_request(accounts.student.client, "GET", file_path, 404, code="NOT_FOUND")
        assert plan in plan_list(student, week)
        first = student.request("GET", report_path(member, week))
        assert first["state"] == "draft" and first["version"] == 1
        assert first["journals"] and task_records(first, task)
        assert plan["id"] in {item["id"] for item in first["items"]}
        assert any(row["id"] == log["id"] and row["kind"] == "task_log" for row in task_records(first, task))
        student.request("GET", report_path(member, week - timedelta(days=7)), **MISSING)

    return verify


def write_race(origin, actor, method, path, bodies, statuses):
    alternate = type(actor)(origin)
    for cookie in actor.cookies:
        alternate.cookies.set_cookie(cookie)
    barrier = Barrier(2, timeout=5)

    def attempt(client, body):
        barrier.wait()
        response = client.request(method, path, body, status=statuses)
        return client.status, response

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(attempt, client, body) for client, body in zip((actor, alternate), bodies)]
        return [future.result() for future in futures]


def initialize_weeks(db, accounts):
    student = accounts.student
    current = week_of(date.fromisoformat(student.client.request("GET", "journals")["today"]))
    old, middle = current - timedelta(days=14), current - timedelta(days=7)
    activated = old - timedelta(days=7)
    assert accounts.advisor.client.request("GET", "meetings") == []

    initial = listing(student.client)
    assert initial["currentWeek"] == initial["enabledWeek"] == str(current)
    assert len(initial["items"]) == 1
    initial_row = initial["items"][0]
    assert (initial_row["studentId"], initial_row["state"], initial_row["missing"], initial_row["canEdit"]) == (
        student.id, "draft", False, True,
    )
    student.client.request("GET", report_path(student, old), **MISSING)
    for member, name, enrollment in ((student, "R11 Z 新一届学生", "2026-09"),
                                     (accounts.other, "R11 A 上一届学生", "2025-09")):
        person_path = f"people/{member.id}"
        person = accounts.admin.request("GET", person_path)
        accounts.admin.request("PATCH", person_path, {
            "version": person["version"], "name": name, "enrollmentMonth": enrollment,
        })
    report_roster = listing(accounts.advisor.client, current)["items"]
    seeded = {student.id, accounts.other.id}
    assert [row["studentId"] for row in report_roster if row["studentId"] in seeded] == [
        student.id, accounts.other.id,
    ], "weekly reports must use roster order across different enrollment years"
    query(db, f"""
        UPDATE labtrack.weekly_report_settings SET enabled_at = '{activated + timedelta(days=2)} 12:00:00+08'::timestamptz
    """)
    earlier_membership(db, student, activated - timedelta(days=7))

    activated_row, = listing(student.client, activated)["items"]
    assert activated_row["required"] is activated_row["missing"] is False
    activated_report = student.client.request("GET", report_path(student, activated))
    assert activated_report["state"] == "draft"
    for week in (old, middle, current):
        row, = listing(student.client, week)["items"]
        assert (row["weekStart"], row["studentId"]) == (str(week), student.id)
        assert row["state"] == "draft" and row["canEdit"]
        assert row["missing"] is (week < current)
        if week < current:
            assert row["required"]
        draft = student.client.request("GET", report_path(student, week))
        assert draft["version"] == 1 and draft["state"] == "draft"

    other = accounts.other
    assert listing(other.client, middle)["items"] == []
    other.client.request("GET", report_path(other, middle), **MISSING)
    current_other, = listing(other.client, current)["items"]
    assert current_other["state"] == "draft" and not current_other["missing"]
    assert not current_other["required"], "a new member's first partial week is optional"
    student.client.request("GET", report_path(student, activated - timedelta(days=7)), **MISSING)
    assert query(db, f"SELECT count(*) FROM labtrack.weekly_report WHERE student_id = '{UUID(student.id)}'") == "0"
    return old, middle, current


def check_first_submission(db, origin, accounts, old, middle):
    member = accounts.student
    student, advisor = member.client, accounts.advisor.client
    topic_a = create_topic(advisor, member, "R11 甲课题：第一条曲线")
    topic_b = create_topic(advisor, member, "R11 乙课题：第二套设备")
    old_due = old + timedelta(days=3)
    task_a = create_task(advisor, member, TASK_A_TITLE, topicId=topic_a["id"], dueDate=str(old_due))
    task_b = create_task(advisor, member, TASK_B_TITLE, topicId=topic_b["id"], dueDate=str(old_due))
    change_membership(advisor, topic_a, accounts.other, "add")
    student_file = upload(student, task_b, "student_material", "r11-private-student")
    advisor_file = upload(advisor, task_b, "advisor_reference", "r11-private-advisor")
    log_b = add_log(student, task_b, LOG_B_TEXT, [student_file[0]])
    fact_time = f"{old + timedelta(days=1)} 12:00:00+08"
    backdate_task(db, task_a, fact_time)
    backdate_task(db, task_b, fact_time)
    day = old + timedelta(days=2)
    journal_path = write_journal(accounts, member, day, JOURNAL_BODY, [task_a, task_b])
    guidance = student.request("POST", "guidance", {
        "question": GUIDANCE_QUESTION, "taskId": task_b["id"], "journalDate": str(day),
    }, status=201)
    query(db, f"UPDATE labtrack.guidance SET created_at = '{fact_time}'::timestamptz WHERE id = '{UUID(guidance['id'])}'")

    plan = create_plan(student, old, task_a)
    plan = student.request("PATCH", f"weekly-items/{plan['id']}", {
        "version": plan["version"], "result": "partial", "reason": PLAN_RESULT,
    })
    existing_next = create_plan(student, middle, task_a, "R11 已有次周周计划")
    endpoint = report_path(member, old)
    first = student.request("GET", endpoint)
    assert len(first["journals"]) == 1
    journal, = first["journals"]
    assert journal["date"] == str(day) and JOURNAL_BODY in journal["summary"]
    assert set(journal["taskIds"]) == {task_a["id"], task_b["id"]}
    assert {(item["taskId"], item["topicId"]) for item in first["tasks"]} == {
        (task_a["id"], topic_a["id"]), (task_b["id"], topic_b["id"]),
    }
    assert len(first["items"]) == 1 and first["items"][0] == plan
    assert first["nextItems"] == [existing_next]
    assert any(row["id"] == guidance["id"] and row["question"] == GUIDANCE_QUESTION for row in first["requests"])
    student.request("POST", endpoint + "/submit", {"version": first["version"]},
                    status=422, code="INVALID_FIELDS")
    student.request("POST", endpoint + "/revisions", {"version": first["version"]},
                    status=409, code="REPORT_DRAFT")

    next_plan = {"goal": NEXT_GOAL, "dueDate": str(middle + timedelta(days=4)), "taskId": task_a["id"]}
    draft = student.request("PUT", endpoint, {
        "version": first["version"], "summary": SUMMARY, "difficulties": DIFFICULTIES, "nextPlans": [next_plan],
    })
    assert draft["version"] > first["version"] and draft["summary"] == SUMMARY
    assert draft["nextPlans"] == [next_plan] and plan_list(student, middle) == [existing_next]

    student_input = [{"version": draft["version"], "difficulties": text}
                     for text in ("R11 并发写入：等待新样本", "R11 并发写入：需要复核批次")]
    writes = write_race(origin, student, "PUT", endpoint, student_input, (200, 409))
    assert sorted(status for status, _ in writes) == [200, 409]
    assert dict(writes)[409]["code"] == "STALE_VERSION"
    winner = dict(writes)[200]
    assert winner["summary"] == SUMMARY and winner["difficulties"] in {d["difficulties"] for d in student_input}
    assert student.request("GET", endpoint) == winner

    # This late task write changes the aggregate while the independent manual version stays unchanged.
    log_a = add_log(student, task_a, LOG_A_TEXT)
    backdate_task(db, task_a, fact_time)
    refreshed = student.request("GET", endpoint)
    assert refreshed["version"] == winner["version"] and refreshed["summary"] == SUMMARY
    assert refreshed["difficulties"] == winner["difficulties"] and refreshed["nextPlans"] == [next_plan]
    assert refreshed["tasks"] != winner["tasks"] and LOG_A_TEXT in json.dumps(refreshed["tasks"], ensure_ascii=False)
    inputs = [{"conclusion": RESULT_A, "taskId": task_a["id"], "sourceId": log_a["id"]},
              {"conclusion": RESULT_B, "taskId": task_b["id"], "sourceId": log_b["id"]}]
    ready = student.request("PUT", endpoint, {"version": refreshed["version"], "progress": inputs})
    assert ready["progress"] == [] and len(ready["progressDraft"]) == 2
    assert ready["summary"] == SUMMARY and ready["nextPlans"] == [next_plan]

    submit = {"version": ready["version"]}
    student.request("POST", endpoint + "/submit", {
        **submit, "nextPlans": [next_plan, {"goal": "R11 不可读取任务的计划", "taskId": str(UUID(int=1))}],
    }, **MISSING)
    assert student.request("GET", endpoint) == ready and plan_list(student, middle) == [existing_next]
    acknowledgments = write_race(origin, student, "POST", endpoint + "/submit", [submit, submit], (200, 409))
    assert [status for status, _ in acknowledgments] == [200, 200]
    saved = acknowledgments[0][1]
    assert acknowledgments[1][1] == saved
    assert student.request("POST", endpoint + "/submit", submit) == saved
    assert saved["state"] == "submitted" and saved["submittedAt"] and saved["summary"] == SUMMARY
    assert saved["difficulties"] == winner["difficulties"] and saved["progressDraft"] == []
    assert len(saved["history"]) == 1 and saved["history"][0]["version"] == saved["version"]
    assert len(saved["journals"]) == 1 and saved["items"] == [plan]
    assert {row["dueDate"] for row in task_records(saved, task_a)} == {str(old_due)}
    assert set(saved["journals"][0]["taskIds"]) == {task_a["id"], task_b["id"]}
    progress = {row["taskId"]: row for row in saved["progress"]}
    assert set(progress) == {task_a["id"], task_b["id"]}
    for task, topic, log, text in ((task_a, topic_a, log_a, RESULT_A), (task_b, topic_b, log_b, RESULT_B)):
        row = progress[task["id"]]
        assert row["valid"] and row["weekStart"] == str(old)
        assert (row["sourceId"], row["sourceKind"], row["topicId"], row["conclusion"]) == (
            log["id"], "task_log", topic["id"], text,
        )
    tomorrow = plan_list(student, middle)
    assert len(tomorrow) == 2 and set(item["goal"] for item in tomorrow) == {NEXT_GOAL, existing_next["goal"]}
    assert {item["id"] for item in saved["nextItems"]} == {item["id"] for item in tomorrow}
    next_item, = (item for item in tomorrow if item["goal"] == NEXT_GOAL)
    assert (next_item["weekStart"], next_item["taskId"], next_item["dueDate"]) == (
        str(middle), task_a["id"], next_plan["dueDate"],
    )
    assert student.request("GET", report_path(member, middle))["items"] == tomorrow
    assert advisor.request("GET", endpoint)["progress"] == saved["progress"]
    advisor_row, = listing(advisor, old, member)["items"]
    assert advisor_row["state"] == "submitted" and not advisor_row["missing"] and not advisor_row["canEdit"]
    student.request("PUT", endpoint, {"version": saved["version"], "summary": "R11 试图覆盖已提交总结"},
                    status=409, code="REPORT_SUBMITTED")

    before_change = advisor.request("GET", task_path(task_a))["task"]
    changed = advisor.request("PATCH", task_path(task_a), {
        "version": before_change["version"], "dueDate": str(middle + timedelta(days=5)),
    })["task"]
    assert changed["dueDate"] != str(old_due)
    reread = student.request("GET", endpoint)
    assert reread["tasks"] == saved["tasks"] and reread["summary"] == SUMMARY
    assert reread["progress"] == saved["progress"] and reread["nextItems"] == saved["nextItems"]

    correction = {"version": saved["version"], "summary": SUMMARY + "。补充复核无异常。"}
    revised = student.request("POST", endpoint + "/revisions", correction)
    assert student.request("POST", endpoint + "/revisions", correction) == revised
    assert revised["version"] > saved["version"] and revised["summary"] == correction["summary"]
    assert revised["tasks"] == saved["tasks"] and revised["progress"] == saved["progress"]
    assert revised["nextItems"] == saved["nextItems"] and len(revised["history"]) == 2
    historical = student.request("GET", f"{endpoint}?version={saved['version']}")
    assert historical["summary"] == SUMMARY and historical["tasks"] == saved["tasks"] and not historical["canEdit"]
    assert historical["progress"] == saved["progress"]
    kept_id = progress[task_a["id"]]["id"]
    removed_id = progress[task_b["id"]]["id"]
    withdrawal = student.request("POST", endpoint + "/revisions", {
        "version": revised["version"], "progress": [{"id": kept_id}],
    })
    assert [item["id"] for item in withdrawal["progress"]] == [kept_id]
    assert withdrawal["tasks"] == saved["tasks"] and withdrawal["nextItems"] == saved["nextItems"]
    restored = student.request("POST", endpoint + "/revisions", {
        "version": withdrawal["version"], "progress": [{"id": kept_id}, inputs[1]],
    })
    assert len(restored["progress"]) == 2
    assert {item["id"] for item in restored["progress"]} == {kept_id, removed_id}
    assert all(item["valid"] and item["weekStart"] == str(old) for item in restored["progress"])
    withdrawn_version = student.request("GET", f"{endpoint}?version={withdrawal['version']}")
    assert withdrawn_version["version"] == withdrawal["version"] and not withdrawn_version["canEdit"]
    assert [item["id"] for item in withdrawn_version["progress"]] == [kept_id]
    assert len(restored["history"]) == 4 and restored["tasks"] == saved["tasks"]
    retried = student.request("POST", endpoint + "/submit", submit)
    assert retried["version"] == saved["version"] and retried["summary"] == SUMMARY
    assert retried["tasks"] == saved["tasks"] and retried["progress"] == saved["progress"]
    assert student.request("GET", endpoint) == restored and plan_list(student, middle) == tomorrow
    return {
        "topic": topic_a, "task_a": task_a, "task_b": task_b, "journal_path": journal_path,
        "log_b": log_b, "files": (student_file, advisor_file), "guidance": guidance,
        "saved": saved, "revised": restored, "inputs": inputs, "progress": progress,
    }


def check_old_reference(accounts, old, middle, evidence):
    member = accounts.student
    student = member.client
    path = report_path(member, middle)
    old_progress = evidence["progress"][evidence["task_a"]["id"]]
    other_progress = evidence["progress"][evidence["task_b"]["id"]]
    draft = student.request("GET", path)
    saved = student.request("POST", path + "/submit", {
        "version": draft["version"], "summary": "R11 次周引用以前的成果，核对延续计划",
        "progress": [{"id": old_progress["id"]}, evidence["inputs"][1]], "nextPlanReason": NO_NEXT_PLAN,
    })
    assert saved["state"] == "submitted" and len(saved["progress"]) == 2
    assert {item["id"] for item in saved["progress"]} == {old_progress["id"], other_progress["id"]}
    assert all(item["weekStart"] == str(old) and item["valid"] for item in saved["progress"])
    assert {item["goal"] for item in saved["items"]} == {"R11 已有次周周计划", NEXT_GOAL}
    assert student.request("GET", report_path(member, old))["progress"] == evidence["revised"]["progress"]


def check_private_access(accounts, old, current, evidence):
    member, collaborator = accounts.student, accounts.other
    advisor, student = accounts.advisor.client, member.client
    path = report_path(member, old)
    task_a, task_b = evidence["task_a"], evidence["task_b"]
    private = [SUMMARY, JOURNAL_BODY, GUIDANCE_QUESTION, LOG_B_TEXT, RESULT_B, NEXT_GOAL]
    assert collaborator.client.request("GET", task_path(task_a))["task"]["id"] == task_a["id"]
    assert collaborator.client.request("GET", report_path(collaborator, current))["studentId"] == collaborator.id
    assert_absent(collaborator.client.request("GET", report_path(collaborator, current)), *private, task_a["id"])
    for actor, denial in ((collaborator.client, MISSING), (accounts.admin, FORBIDDEN), (accounts.secretary.client, FORBIDDEN)):
        denied = actor.request("GET", path, **denial)
        assert_absent(denied, *private)
        assert_absent(actor.request("GET", f"{path}?version={evidence['saved']['version']}", **denial), *private)
        assert_absent(listing(actor, old, member, **denial), *private)
        for method, target in (("PUT", path), ("POST", path + "/submit"), ("POST", path + "/revisions")):
            message = actor.request(method, target, {"version": evidence["revised"]["version"]}, status=(403, 404))
            assert_absent(message, *private)
    advisor.request("PUT", path, {"version": evidence["revised"]["version"], "summary": "导师代写不获授权"},
                    **FORBIDDEN)
    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": collaborator.account_id})
    try:
        assert_absent(accounts.admin.request("GET", path, **MISSING), *private)
    finally:
        accounts.admin.request("DELETE", "session/impersonation")

    # Reassign an independent task after removing its personal-topic link.
    for file_path, content in evidence["files"]:
        assert raw_request(student, "GET", file_path, 200)[0] == content
    latest = advisor.request("GET", task_path(task_b))["task"]
    detached = advisor.request("POST", task_path(task_b) + "/topic", {
        "version": latest["version"], "topicId": None,
    })["task"]
    reassigned = advisor.request("POST", task_path(task_b) + "/reassign", {
        "version": detached["version"], "assigneeId": collaborator.id,
    })["task"]
    assert reassigned["assignee"]["id"] == collaborator.id
    for target in (path, f"{path}?version={evidence['saved']['version']}"):
        clipped = student.request("GET", target)
        assert SUMMARY in clipped["summary"] and clipped["difficulties"] == evidence["saved"]["difficulties"]
        journal, = clipped["journals"]
        assert JOURNAL_BODY in journal["summary"] and journal["taskIds"] == [task_a["id"]]
        assert task_records(clipped, task_a) and not task_records(clipped, task_b)
        clipped_progress = {item["id"]: item for item in clipped["progress"]}
        allowed = evidence["progress"][task_a["id"]]
        revoked = evidence["progress"][task_b["id"]]
        assert clipped_progress[allowed["id"]] == allowed
        kept = clipped_progress[revoked["id"]]
        assert kept["conclusion"] == RESULT_B and kept["weekStart"] == str(old)
        assert kept["taskId"] is kept["sourceId"] is kept["topicId"] is None
        assistance, = [entry for entry in clipped["requests"] if entry["id"] == evidence["guidance"]["id"]]
        assert assistance["taskId"] is assistance["question"] is None
        assert_absent(clipped, task_b["id"], task_b["title"], LOG_B_TEXT, GUIDANCE_QUESTION, evidence["log_b"]["id"],
                      *(file_path for file_path, _ in evidence["files"]))
        full = advisor.request("GET", target)
        assert task_records(full, task_b) and any(item["taskId"] == task_b["id"] for item in full["progress"])
    student.request("GET", task_path(task_b), **MISSING)
    student.request("GET", f"{task_path(task_b)}/logs/{evidence['log_b']['id']}/versions", **MISSING)
    for file_path, content in evidence["files"]:
        with_new_owner, _ = raw_request(collaborator.client, "GET", file_path, 200)
        assert with_new_owner == content
        raw_request(student, "GET", file_path, 404, code="NOT_FOUND")
    collaborator.client.request("GET", evidence["journal_path"], **MISSING)
    assert collaborator.client.request("GET", task_path(task_b) + "/journal-links") == []
    assert_absent(collaborator.client.request("GET", report_path(collaborator, current)), *private)

    current_path = report_path(member, current)
    current_draft = student.request("GET", current_path)
    attempted = student.request("POST", current_path + "/submit", {
        "version": current_draft["version"], "summary": "R11 尝试复用已撤销的来源",
        "progress": [{"id": evidence["progress"][task_b["id"]]["id"]}], "nextPlanReason": NO_NEXT_PLAN,
    }, **MISSING)
    assert_absent(attempted, *private)
    assert student.request("GET", current_path) == current_draft


def prepare_transfer(db, accounts, middle, topic):
    advisor, student = accounts.advisor.client, accounts.student.client
    task = create_task(advisor, accounts.student, "R11 已有独立任务：光谱基线测量")
    old_log = "R11 转入前的任务日志：校准仪首次测量完成"
    old_file = upload(student, task, "student_material", "r11-before-scope-transfer")
    add_log(student, task, old_log, [old_file[0]])
    last_day = middle + timedelta(days=6)
    backdate_task(db, task, f"{last_day} 23:59:59+08")
    journal_body = "R11 课题共享后仍属作者的个人实验日志"
    journal = write_journal(accounts, accounts.student, last_day, journal_body, [task])
    middle_report = student.request("GET", report_path(accounts.student, middle))
    rows = task_records(middle_report, task)
    assert rows and {row["topicId"] for row in rows} == {None}
    assert old_log in json.dumps(rows, ensure_ascii=False)

    request = student.request("POST", "task-topic-requests", {
        "taskIds": [task["id"]], "topicId": topic["id"],
    }, status=201)
    assert request["state"] == "pending"
    scope_path = f"task-topic-requests/{request['id']}"
    preview = advisor.request("POST", scope_path + "/preview")
    assert preview["taskIds"] == [task["id"]] and accounts.other.id in preview["memberIds"]
    accounts.other.client.request("GET", task_path(task), **MISSING)
    raw_request(accounts.other.client, "GET", old_file[0], 404, code="NOT_FOUND")
    return task, topic, old_log, old_file, journal, journal_body, scope_path, preview["scopeVersion"]


def finish_transfer(db, accounts, middle, current, transfer):
    task, topic, old_log, old_file, journal, journal_body, scope_path, scope_version = transfer
    advisor, student, collaborator = accounts.advisor.client, accounts.student.client, accounts.other.client
    prior_report_path = report_path(accounts.student, middle)
    saved = student.request("GET", prior_report_path)
    assert saved["state"] == "submitted"
    result = advisor.request("POST", scope_path + "/decision", {"decision": "approve", "scopeVersion": scope_version})
    assert result["state"] == "approved"
    assert collaborator.request("GET", task_path(task))["task"]["topicId"] == topic["id"]
    assert raw_request(collaborator, "GET", old_file[0], 200)[0] == old_file[1]
    assert old_log in json.dumps(collaborator.request("GET", task_path(task) + "/materials"), ensure_ascii=False)

    after_text = "R11 转入后任务日志：本周复验得到稳定结果"
    after_log = add_log(student, task, after_text)
    after_id, task_id = UUID(after_log["id"]), UUID(task["id"])
    instant = f"{current} 00:00:00+08"
    # Place the real transfer and subsequent log on the other side of the Beijing week boundary.
    query(db, f"""
        BEGIN;
        UPDATE labtrack.task_topic_period SET started_at = '{instant}'::timestamptz
             WHERE task_id = '{task_id}' AND ended_at IS NULL;
        UPDATE labtrack.task_event SET occurred_at = '{instant}'::timestamptz
             WHERE task_id = '{task_id}' AND (kind = 'topic_changed' OR material->>'logId' = '{after_id}');
        UPDATE labtrack.task_log SET created_at = '{instant}'::timestamptz,
             updated_at = '{instant}'::timestamptz WHERE id = '{after_id}';
        UPDATE labtrack.task_log_version SET saved_at = '{instant}'::timestamptz WHERE log_id = '{after_id}';
        COMMIT;
    """)
    assert student.request("GET", prior_report_path)["tasks"] == saved["tasks"]
    assert {row["topicId"] for row in task_records(saved, task)} == {None}
    assert_absent(saved["tasks"], after_text)
    current_report = student.request("GET", report_path(accounts.student, current))
    current_rows = task_records(current_report, task)
    assert current_rows and {row["topicId"] for row in current_rows} == {topic["id"]}
    assert after_text in json.dumps(current_rows, ensure_ascii=False)
    assert_absent(current_rows, old_log)
    assert not task_records(collaborator.request("GET", report_path(accounts.other, current)), task)
    collaborator.request("GET", prior_report_path, **MISSING)
    collaborator.request("GET", journal, **MISSING)
    assert collaborator.request("GET", task_path(task) + "/journal-links") == []
    assert_absent(collaborator.request("GET", task_path(task) + "/materials"), journal_body)


def check_long_conclusion(accounts, current):
    member = accounts.student
    student = member.client
    path = report_path(member, current)
    draft = student.request("GET", path)
    rand = Random(280)
    # Varied CJK codepoints stress the byte length of the unique index and the 4,000-character request limit.
    long_text = "".join(chr(rand.randrange(0x4E00, 0x9FFF)) for _ in range(3998))
    saved = student.request("POST", path + "/submit", {
        "version": draft["version"], "summary": "R11 本周完成了独立实验结果复核",
        "progress": [{"conclusion": long_text}], "nextPlanReason": NO_NEXT_PLAN,
    })
    assert saved["state"] == "submitted"
    long_progress, = saved["progress"]
    assert long_progress["conclusion"] == long_text and long_progress["valid"]
    assert long_progress["weekStart"] == str(current)
    assert student.request("GET", path)["progress"] == [long_progress]
    assert accounts.advisor.client.request("GET", path)["progress"] == [long_progress]


def test_r11(db, origin, accounts):
    old, middle, current = initialize_weeks(db, accounts)
    evidence = check_first_submission(db, origin, accounts, old, middle)
    preview_without_r10 = (os.environ.get("LABTRACK_R11_PREVIEW") == "1"
                           and query(db, "SELECT to_regclass('labtrack.task_topic_request') IS NULL") == "t")
    if preview_without_r10:
        print("R11 preview: skipping R10 transfer because migration 0037 is absent", flush=True)
        check_old_reference(accounts, old, middle, evidence)
    else:
        transfer = prepare_transfer(db, accounts, middle, evidence["topic"])
        check_old_reference(accounts, old, middle, evidence)
        finish_transfer(db, accounts, middle, current, transfer)
    check_private_access(accounts, old, current, evidence)
    check_long_conclusion(accounts, current)
    print("R11 HTTP: three weeks without meetings, concurrent edits and submits, historical attribution, private sources,"
          " and 3998-character progress", flush=True)

    # The browser uses a separate student's untouched reports for all three weeks.
    other = accounts.other
    earlier_membership(db, other, old - timedelta(days=7))
    return {
        "weeks": [str(old), str(middle), str(current)], "authorId": other.id,
        "restrictedStudentId": accounts.student.id, "restrictedSummary": SUMMARY,
        "restrictedTaskTitle": TASK_A_TITLE, "sharedTaskId": evidence["task_a"]["id"],
        "restrictedVersion": evidence["saved"]["version"],
    }
