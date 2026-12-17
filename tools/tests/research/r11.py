"""Exercise personal weekly reports through the leased server and browser."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
import json
import os
from random import Random
from pathlib import Path
import runpy
from threading import Barrier
from time import monotonic, sleep
from urllib.parse import urlencode
from uuid import UUID
from zoneinfo import ZoneInfo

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
LOG_VERSION_ONE = "R11 上周取样日志第一版：暂未确认曲线可用"
LOG_VERSION_TWO = "R11 本周取样日志第二版：复核确认曲线可用"
BOUNDARY_LOG = "R11 周日晚已保存的实验日志第二版：采样确认"
BOUNDARY_CONCLUSION = "R11 周末的试验数据确认可以用于后续分析"
BROWSER_REVOKED_TASK = "R11 转派前仅原作者可读的任务标题"
BROWSER_REVOKED_LOG = "R11 转派后不能从周报看到的任务日志摘要"
BROWSER_REVOKED_CONCLUSION = "R11 已草写的个人实验结论"
BROWSER_REVOKED_PLAN = "R11 等待重选关联任务的下周计划"
BROWSER_TOPIC = "R11 浏览器无任务来源的个人课题"
BROWSER_ADVISOR_MATERIAL_TASK = "R11 浏览器可读导师附件的任务"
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


def add_collaborator(advisor, topic, student):
    path = f"topics/{topic['id']}/members"
    body = {"action": "add", "studentId": student.id}
    preview = advisor.request("POST", path + "/preview", body)
    return advisor.request("POST", path, {**body, "scopeVersion": preview["scopeVersion"], "handoffs": []})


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


def check_reviewer_progress(advisor, endpoint, author_report, eligible_topics):
    review = advisor.request("GET", endpoint)
    assert review["canReview"]
    expected_topics = sorted(eligible_topics, key=lambda topic: topic["id"])
    for item in review["progress"]:
        assert sorted(item["correctionTopics"], key=lambda topic: topic["id"]) == expected_topics
    assert all(item["correctionTopics"] == [] for item in author_report["progress"])
    assert [{**item, "correctionTopics": []} for item in review["progress"]] == author_report["progress"]

    historical = advisor.request("GET", f"{endpoint}?version={author_report['version']}")
    assert not historical["canReview"]
    assert historical["progress"] == author_report["progress"]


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


def backdate_topic(db, topic, day):
    key = UUID(topic["id"])
    query(db, f"UPDATE labtrack.research_topic_period SET started_at = '{day} 12:00:00+08'::timestamptz "
              f"WHERE topic_id = '{key}' AND ended_at IS NULL")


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
    old_log = "R11 升级前原始任务日志与参考材料"
    add_log(student, task, old_log, [student_file[0]])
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
        assert any(row["summary"] == old_log for row in task_records(first, task))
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


def check_unused_student_deletion(accounts):
    admin = accounts.admin
    person = admin.request("POST", "people", {"name": "R11 验收后可删除的未开户学生", "kind": "student"}, status=201)
    path = f"people/{person['id']}"
    admin.request("DELETE", f"{path}?version={person['version']}", status=204)
    admin.request("GET", path, **MISSING)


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
    for topic in (topic_a, topic_b):
        backdate_topic(db, topic, old - timedelta(days=14))
    old_due = old + timedelta(days=3)
    task_a = create_task(advisor, member, TASK_A_TITLE, topicId=topic_a["id"], dueDate=str(old_due))
    task_b = create_task(advisor, member, TASK_B_TITLE, topicId=topic_b["id"], dueDate=str(old_due))
    add_collaborator(advisor, topic_a, accounts.other)
    student_file = upload(student, task_b, "student_material", "r11-private-student")
    advisor_file = upload(advisor, task_b, "advisor_reference", "r11-private-advisor")
    advisor_attachment, = [event for event in student.request("GET", task_path(task_b))["timeline"]
                           if event["kind"] == "attachment_added" and event["actor"]["id"] == accounts.advisor.id]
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
    for invalid in (
        {"goal": "R11 草稿应验证新任务标题", "newTask": {"title": "  "}},
        {"goal": "R11 草稿应验证计划日期", "dueDate": "2026-02-30"},
        {"goal": "R11 草稿应验证新任务截止日期", "newTask": {"title": "复核实验", "dueDate": "2026-02-30"}},
    ):
        student.request("PUT", endpoint, {"version": first["version"], "nextPlans": [invalid]},
                        status=422, code="INVALID_FIELDS")
    assert student.request("GET", endpoint) == first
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
    mentor_evidence, = [event for event in refreshed["tasks"] if event["id"] == advisor_attachment["id"]]
    assert not mentor_evidence["canCite"], "advisor attachments are readable but cannot serve as the student's progress"
    student.request("PUT", endpoint, {
        "version": refreshed["version"], "progress": [
            {"conclusion": "R11 尝试把导师上传记录当作本人进展", "sourceId": advisor_attachment["id"]},
        ],
    }, **MISSING)
    assert student.request("GET", endpoint) == refreshed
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
        assert row["valid"] and row["weekStart"] == row["reportWeekStart"] == str(old)
        assert row["version"] == 1 and row["corrections"] == []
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
    check_reviewer_progress(advisor, endpoint, saved, [
        {"id": topic["id"], "title": topic["title"]} for topic in (topic_a, topic_b)
    ])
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
    assert {item["id"]: item for item in restored["progress"]} == {
        kept_id: progress[task_a["id"]],
        removed_id: {**progress[task_b["id"]], "version": progress[task_b["id"]]["version"] + 2},
    }
    withdrawn_version = student.request("GET", f"{endpoint}?version={withdrawal['version']}")
    assert withdrawn_version["version"] == withdrawal["version"] and not withdrawn_version["canEdit"]
    assert [item["id"] for item in withdrawn_version["progress"]] == [kept_id]
    assert len(restored["history"]) == 4 and restored["tasks"] == saved["tasks"]
    retried = student.request("POST", endpoint + "/submit", submit)
    assert retried["version"] == saved["version"] and retried["summary"] == SUMMARY
    assert retried["tasks"] == saved["tasks"] and retried["progress"] == saved["progress"]
    assert student.request("GET", endpoint) == restored and plan_list(student, middle) == tomorrow
    return {
        "topic": topic_a, "other_topic": topic_b, "task_a": task_a, "task_b": task_b, "journal_path": journal_path,
        "log_b": log_b, "files": (student_file, advisor_file), "guidance": guidance,
        "saved": saved, "revised": restored, "inputs": inputs, "progress": progress,
    }


def check_old_reference(accounts, old, middle, evidence, boundary_evidence):
    member = accounts.student
    student = member.client
    path = report_path(member, middle)
    old_progress = evidence["progress"][evidence["task_a"]["id"]]
    other_progress = evidence["progress"][evidence["task_b"]["id"]]
    draft = student.request("GET", path)
    mentioned_in_a = {old_progress["id"], other_progress["id"]}
    first_published_in_b = {
        "conclusion": "R11 次周首次整理出上周实验日志中留存的结论",
        "sourceId": evidence["saved"]["journals"][0]["id"],
    }
    saved = student.request("POST", path + "/submit", {
        "version": draft["version"], "summary": "R11 次周引用以前的成果，核对延续计划",
        "progress": [{"id": old_progress["id"]}, evidence["inputs"][1], first_published_in_b, boundary_evidence],
        "nextPlanReason": NO_NEXT_PLAN,
    })
    assert saved["state"] == "submitted" and len(saved["progress"]) == 4
    boundary, = [item for item in saved["progress"] if item["conclusion"] == BOUNDARY_CONCLUSION]
    assert boundary["sourceId"] == boundary_evidence["sourceId"] and boundary["weekStart"] == str(middle) and boundary["valid"]
    new, = [item for item in saved["progress"] if item["id"] not in mentioned_in_a | {boundary["id"]}]
    assert new["sourceId"] == first_published_in_b["sourceId"] and new["sourceKind"] == "journal"
    assert new["conclusion"] == first_published_in_b["conclusion"]
    assert all(item["weekStart"] == str(old) and item["valid"]
               for item in saved["progress"] if item["id"] != boundary["id"])
    carried = [{"id": old_progress["id"]}, {"id": other_progress["id"]}, {"id": boundary["id"]}]
    withdrawn = student.request("POST", path + "/revisions", {"version": saved["version"], "progress": carried})
    assert {item["id"] for item in withdrawn["progress"]} == mentioned_in_a | {boundary["id"]}
    restored = student.request("POST", path + "/revisions", {
        "version": withdrawn["version"], "progress": [*carried, first_published_in_b],
    })
    assert len(restored["progress"]) == 4 and boundary in restored["progress"]
    assert {**new, "version": new["version"] + 2} in restored["progress"]
    assert all(item["weekStart"] == str(old) and item["valid"]
               for item in restored["progress"] if item["id"] != boundary["id"])
    assert restored["tasks"] == saved["tasks"] and restored["weekStart"] == str(middle)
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


def prepare_revised_log(db, accounts, middle, current, topic):
    member = accounts.student
    student, advisor = member.client, accounts.advisor.client
    old_topic = create_topic(advisor, member, "R11 取样日志第一版时的原课题")
    backdate_topic(db, old_topic, middle - timedelta(days=1))
    task = create_task(advisor, member, "R11 跨周更新同一份任务日志", topicId=old_topic["id"])
    log = add_log(student, task, LOG_VERSION_ONE)
    backdate_task(db, task, f"{middle + timedelta(days=2)} 12:00:00+08")
    past_path = report_path(member, middle)
    earlier = student.request("GET", past_path)
    assert earlier["state"] == "draft"
    previous, = [row for row in task_records(earlier, task) if row["summary"] == LOG_VERSION_ONE]
    assert previous["topicId"] == old_topic["id"]
    assert not task_records(student.request("GET", report_path(member, current)), task)
    task_pathname = task_path(task)
    latest = advisor.request("GET", task_pathname)["task"]
    advisor.request("POST", task_pathname + "/topic", {"version": latest["version"], "topicId": topic["id"]})
    log_path = task_pathname + f"/logs/{log['id']}"
    result = student.request("PATCH", log_path, {"version": log["version"], "blocks": document(LOG_VERSION_TWO)})
    assert result["version"] == log["version"] + 1

    earlier_again = student.request("GET", past_path)
    assert earlier_again["state"] == "draft"
    assert any(row["summary"] == LOG_VERSION_ONE and row["topicId"] == old_topic["id"]
               for row in task_records(earlier_again, task))
    assert_absent(earlier_again, LOG_VERSION_TWO)
    current_report = student.request("GET", report_path(member, current))
    fact, = [row for row in task_records(current_report, task) if row["summary"] == LOG_VERSION_TWO]
    assert fact["topicId"] == topic["id"]
    local_time = datetime.fromisoformat(fact["occurredAt"]).astimezone(ZoneInfo("Asia/Shanghai"))
    assert week_of(local_time.date()) == current
    return past_path, log_path, log["version"]


def prepare_log_save_boundary(db, accounts, middle, current, topic):
    member = accounts.student
    advisor, student = accounts.advisor.client, member.client
    task = create_task(advisor, member, "R11 服务器周切换时保存的第二版日志", topicId=topic["id"])
    log = add_log(student, task, "R11 周中记录过仪器状态")
    backdate_task(db, task, f"{middle + timedelta(days=2)} 19:00:00+08")
    endpoint = task_path(task)
    saved = student.request("PATCH", endpoint + f"/logs/{log['id']}", {
        "version": log["version"], "blocks": document(BOUNDARY_LOG),
    })
    assert saved["version"] == 2
    event, = [entry for entry in student.request("GET", endpoint)["timeline"] if entry["kind"] == "log_updated"]
    log_id, event_id = UUID(log["id"]), UUID(event["id"])
    sunday = middle + timedelta(days=6)
    query(db, f"""
        BEGIN;
        UPDATE labtrack.task_log_version SET saved_at = '{sunday} 23:59:59+08'::timestamptz
             WHERE log_id = '{log_id}' AND version = 2;
        UPDATE labtrack.task_event SET occurred_at = '{current} 00:00:00+08'::timestamptz WHERE id = '{event_id}';
        COMMIT;
    """)
    old_report = student.request("GET", report_path(member, middle))
    fact, = [row for row in task_records(old_report, task) if row["summary"] == BOUNDARY_LOG]
    local = datetime.fromisoformat(fact["occurredAt"]).astimezone(ZoneInfo("Asia/Shanghai"))
    assert local.date() == sunday and fact["topicId"] == topic["id"]
    assert fact["id"] == event["id"] and fact["canCite"]
    assert_absent(student.request("GET", report_path(member, current)), BOUNDARY_LOG)
    return {"conclusion": BOUNDARY_CONCLUSION, "sourceId": event["id"]}


def check_later_topic(accounts, middle, current):
    member = accounts.student
    student, advisor = member.client, accounts.advisor.client
    topic = create_topic(advisor, member, "R11 本周才建立的个人课题")
    old = student.request("GET", report_path(member, middle))
    journal, = old["journals"]
    endpoint = report_path(member, current)
    draft = student.request("GET", endpoint)
    assert {"id": topic["id"], "title": topic["title"]} in draft["eligibleTopics"]
    assert topic["id"] not in {option["id"] for option in old["eligibleTopics"]}
    student.request("POST", endpoint + "/submit", {
        "version": draft["version"], "summary": "R11 不得把上周成果归入当时尚未建立的课题",
        "progress": [{"conclusion": "R11 旧实验依据不能晚归新课题", "sourceId": journal["id"], "topicId": topic["id"]}],
        "nextPlanReason": NO_NEXT_PLAN,
    }, **MISSING)
    assert student.request("GET", endpoint) == draft


def check_deleted_log_snapshot(accounts, fixture):
    past_path, log_path, version = fixture
    student, advisor = accounts.student.client, accounts.advisor.client
    saved = student.request("GET", past_path)
    assert saved["state"] == "submitted" and LOG_VERSION_ONE in json.dumps(saved["tasks"], ensure_ascii=False)
    first_saved = saved["history"][0]["version"]
    first_path = f"{past_path}?version={first_saved}"
    assert LOG_VERSION_ONE in json.dumps(student.request("GET", first_path)["tasks"], ensure_ascii=False)
    advisor.request("DELETE", f"{log_path}/versions/{version}", status=204)
    assert version not in {item["version"] for item in student.request("GET", log_path + "/versions")}
    for actor in (student, advisor):
        assert_absent(actor.request("GET", past_path), LOG_VERSION_ONE, LOG_VERSION_TWO)
        assert_absent(actor.request("GET", first_path), LOG_VERSION_ONE, LOG_VERSION_TWO)


def check_historical_task_facts(db, accounts, middle, current, topic):
    member, successor = accounts.student, accounts.other
    advisor, student = accounts.advisor.client, member.client
    former = middle - timedelta(days=1)
    overdue = create_task(advisor, member, "R11 补报周内由本人负责的超期任务", topicId=topic["id"], dueDate=str(former))
    pending = create_task(advisor, member, "R11 补报周内等待验收的任务", topicId=topic["id"])
    student.request("POST", task_path(pending) + "/status", {"version": pending["version"], "status": "pending_review"})
    for task in (overdue, pending):
        backdate_task(db, task, f"{former} 12:00:00+08")
        latest = advisor.request("GET", task_path(task))["task"]
        advisor.request("POST", task_path(task) + "/reassign", {
            "version": latest["version"], "assigneeId": successor.id,
        })
        assert student.request("GET", task_path(task))["task"]["assignee"]["id"] == successor.id
    historical = student.request("GET", report_path(member, middle))
    assert historical["state"] == "draft"
    assert any(record["kind"] == "overdue" for record in task_records(historical, overdue))
    assert any(record["kind"] == "awaiting_review" for record in task_records(historical, pending))

    current_task = create_task(advisor, member, "R11 本周仍有进展的已超期任务", dueDate=str(current - timedelta(days=1)))
    work = "R11 本周已经尝试修复，任务仍超出原期限"
    add_log(student, current_task, work)
    current_report = student.request("GET", report_path(member, current))
    records = task_records(current_report, current_task)
    assert any(record["summary"] == work for record in records)
    assert any(record["kind"] == "overdue" for record in records)


def check_long_conclusion(accounts, current, evidence):
    member = accounts.student
    student = member.client
    path = report_path(member, current)
    draft = student.request("GET", path)
    rand = Random(280)
    # Varied CJK codepoints stress the byte length of the unique index and the 4,000-character request limit.
    long_text = "".join(chr(rand.randrange(0x4E00, 0x9FFF)) for _ in range(3998))
    same_text = "R11 两类实验分别核对，均满足各自的误差上限"
    topics = (evidence["topic"]["id"], evidence["other_topic"]["id"])
    saved = student.request("POST", path + "/submit", {
        "version": draft["version"], "summary": "R11 本周完成了独立实验结果复核",
        "progress": [{"conclusion": long_text}, *[{"conclusion": same_text, "topicId": topic} for topic in topics]],
        "nextPlanReason": NO_NEXT_PLAN,
    })
    assert saved["state"] == "submitted" and len(saved["progress"]) == 3
    long_progress, = [item for item in saved["progress"] if item["conclusion"] == long_text]
    assert long_progress["valid"] and long_progress["weekStart"] == str(current)
    same_text_entries = [item for item in saved["progress"] if item["conclusion"] == same_text]
    assert {item["topicId"] for item in same_text_entries} == set(topics)
    assert len({item["id"] for item in same_text_entries}) == 2
    assert all(item["sourceKind"] == "report" and item["taskId"] is None and item["valid"]
               for item in same_text_entries)
    assert student.request("GET", path)["progress"] == saved["progress"]
    advisor = accounts.advisor.client
    check_reviewer_progress(advisor, path, saved, draft["eligibleTopics"])
    third = create_topic(advisor, member, "R11 修订后结论的新归属课题")
    kept, = [item for item in same_text_entries if item["topicId"] == topics[0]]
    revised = student.request("POST", path + "/revisions", {
        "version": saved["version"], "progress": [{"id": long_progress["id"]}, {"id": kept["id"]},
                                                {"conclusion": same_text, "topicId": third["id"]}],
    })
    assert revised["version"] > saved["version"] and len(revised["progress"]) == 3
    current_same_text = [item for item in revised["progress"] if item["conclusion"] == same_text]
    assert {item["topicId"] for item in current_same_text} == {topics[0], third["id"]}
    assert kept in current_same_text and all(item["valid"] and item["weekStart"] == str(current) for item in current_same_text)
    first = student.request("GET", f"{path}?version={saved['version']}")
    assert {item["topicId"] for item in first["progress"] if item["conclusion"] == same_text} == set(topics)


def await_activity(db, condition, message):
    deadline = monotonic() + 2.5
    while monotonic() < deadline:
        if query(db, condition) == "t":
            return
        sleep(0.04)
    raise AssertionError(message)


def check_scope_and_report_concurrently(db, accounts, old, topic):
    member = accounts.student
    student, advisor = member.client, accounts.advisor.client
    week = old - timedelta(days=7)
    next_week = week + timedelta(days=7)
    invented = [create_task(advisor, member, f"R11 并发确认已有独立任务 {number}") for number in (1, 2)]
    first, second = sorted(invented, key=lambda item: item["id"])
    batch = [first["id"], second["id"]]
    request = student.request("POST", "task-topic-requests", {"taskIds": batch, "topicId": topic["id"]}, status=201)
    scope = f"task-topic-requests/{request['id']}"
    preview = advisor.request("POST", scope + "/preview")
    assert preview["taskIds"] == batch
    report = report_path(member, week)
    draft = student.request("GET", report)
    marker = "R11 周报与转入交错计划"
    selected = [{"goal": f"{marker} {index}", "taskId": task["id"]}
                for index, task in enumerate((second, first), start=1)]
    payload = {"version": draft["version"], "summary": "R11 并发提交时逆序选择任务",
               "noProgressReason": "R11 本周按原安排执行，暂无新增结论", "nextPlans": selected}
    decision = {"decision": "approve", "scopeVersion": preview["scopeVersion"]}
    first_id = UUID(first["id"])
    blocker = f"""
        BEGIN;
        SELECT id FROM labtrack.task WHERE id = '{first_id}' FOR UPDATE;
        SELECT pg_sleep(4) /* r11_scope_interleave */;
        COMMIT;
    """
    holding = """
        SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                      AND wait_event = 'PgSleep' AND query LIKE '%r11_scope_interleave%')
    """
    waiting = """
        SELECT count(*) >= {count} FROM pg_stat_activity WHERE datname = current_database()
                   AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()
    """
    with ThreadPoolExecutor(max_workers=3) as pool:
        hold = pool.submit(query, db, blocker)
        await_activity(db, holding, "test connection could not lock first task")
        approve = pool.submit(advisor.request, "POST", scope + "/decision", decision, status=(200, 409))
        await_activity(db, waiting.format(count=1), "advisor approval did not wait on the first task")
        submit = pool.submit(student.request, "POST", report + "/submit", payload, status=(200, 409))
        await_activity(db, waiting.format(count=2), "report submission did not overlap the waiting approval")
        hold.result(timeout=7)
        decision_result, report_result = approve.result(timeout=8), submit.result(timeout=8)

    if advisor.status == 409:
        assert decision_result["code"] == "STALE_VERSION"
        for task in (first, second):
            assert advisor.request("GET", task_path(task))["task"]["topicId"] is None
        refreshed = advisor.request("POST", scope + "/preview")
        decision_result = advisor.request("POST", scope + "/decision", {**decision, "scopeVersion": refreshed["scopeVersion"]})
    if student.status == 409:
        assert report_result["code"] == "STALE_VERSION"
        assert student.request("GET", report)["state"] == "draft"
        assert not [item for item in plan_list(student, next_week) if item["goal"].startswith(marker)]
        current = student.request("GET", report)
        report_result = student.request("POST", report + "/submit", {**payload, "version": current["version"]})
    assert decision_result["state"] == "approved" and report_result["state"] == "submitted"
    assert {advisor.request("GET", task_path(task))["task"]["topicId"] for task in (first, second)} == {topic["id"]}
    inserted = [item for item in plan_list(student, next_week) if item["goal"].startswith(marker)]
    assert len(inserted) == 2 and {item["taskId"] for item in inserted} == set(batch)
    assert {item["id"] for item in inserted} <= {item["id"] for item in report_result["nextItems"]}


def prepare_browser(db, accounts, weeks, evidence):
    old, middle, current = weeks
    member = accounts.other
    student, advisor = member.client, accounts.advisor.client
    earlier_membership(db, member, old - timedelta(days=7))
    topic = create_topic(advisor, member, BROWSER_TOPIC)
    visible = create_task(advisor, member, BROWSER_ADVISOR_MATERIAL_TASK)
    upload(advisor, visible, "advisor_reference", "r11-browser-advisor-material")
    hidden = create_task(advisor, member, BROWSER_REVOKED_TASK)
    log = add_log(student, hidden, BROWSER_REVOKED_LOG)
    path = report_path(member, current)
    before = student.request("GET", path)
    before_joining = student.request("GET", report_path(member, old))
    shared_id = evidence["topic"]["id"]
    assert shared_id in {option["id"] for option in before["eligibleTopics"]}
    assert shared_id not in {option["id"] for option in before_joining["eligibleTopics"]}
    plan_due = str(current + timedelta(days=10))
    report = student.request("PUT", path, {
        "version": before["version"], "summary": "R11 转派前浏览器作者已保存的个人总结",
        "progress": [{"conclusion": BROWSER_REVOKED_CONCLUSION, "taskId": hidden["id"], "sourceId": log["id"]}],
        "nextPlans": [{"goal": BROWSER_REVOKED_PLAN, "taskId": hidden["id"], "dueDate": plan_due}],
    })
    assert report["progressDraft"][0]["sourceId"] == log["id"]
    assert report["nextPlans"][0]["taskId"] == hidden["id"]
    latest = advisor.request("GET", task_path(hidden))["task"]
    advisor.request("POST", task_path(hidden) + "/reassign", {
        "version": latest["version"], "assigneeId": accounts.student.id,
    })
    reopened = student.request("GET", path)
    assert reopened["summary"] == report["summary"] and reopened["version"] == report["version"]
    assert reopened["progressDraft"] == [{"unavailable": True, "conclusion": BROWSER_REVOKED_CONCLUSION}]
    assert reopened["nextPlans"] == [{"unavailable": True, "goal": BROWSER_REVOKED_PLAN, "dueDate": plan_due}]
    assert_absent(reopened, hidden["id"], log["id"], BROWSER_REVOKED_TASK, BROWSER_REVOKED_LOG)
    assert any(record["kind"] == "attachment_added" and not record["canCite"]
               for record in task_records(reopened, visible))
    attempts = (({}, "部分进展来源已不可用"),
                ({"progress": [], "noProgressReason": "R11 已移除进展引用"}, "部分下周计划关联任务已不可用"))
    for extra, reason in attempts:
        rejected = student.request("POST", path + "/submit", {"version": reopened["version"], **extra},
                                   status=422, code="INVALID_FIELDS")
        assert reason in rejected["message"]
        assert_absent(rejected, hidden["id"], log["id"], BROWSER_REVOKED_TASK, BROWSER_REVOKED_LOG)
        assert student.request("GET", path) == reopened
    assert not plan_list(student, current + timedelta(days=7))
    return {
        "weeks": [str(old), str(middle), str(current)], "authorId": member.id,
        "restrictedStudentId": accounts.student.id, "restrictedSummary": SUMMARY,
        "restrictedTaskTitle": TASK_A_TITLE, "sharedTaskId": evidence["task_a"]["id"],
        "restrictedVersion": evidence["saved"]["version"], "browserTopicId": topic["id"],
        "browserTopic": BROWSER_TOPIC, "revokedTitle": BROWSER_REVOKED_TASK, "revokedLog": BROWSER_REVOKED_LOG,
        "advisorAttachmentOption": BROWSER_ADVISOR_MATERIAL_TASK + " · 添加附件",
    }


def test_r11(db, origin, accounts):
    check_unused_student_deletion(accounts)
    old, middle, current = initialize_weeks(db, accounts)
    evidence = check_first_submission(db, origin, accounts, old, middle)
    changed_log = prepare_revised_log(db, accounts, middle, current, evidence["other_topic"])
    check_historical_task_facts(db, accounts, middle, current, evidence["topic"])
    transfer = prepare_transfer(db, accounts, middle, evidence["topic"])
    boundary = prepare_log_save_boundary(db, accounts, middle, current, evidence["other_topic"])
    check_old_reference(accounts, old, middle, evidence, boundary)
    check_later_topic(accounts, middle, current)
    finish_transfer(db, accounts, middle, current, transfer)
    check_deleted_log_snapshot(accounts, changed_log)
    check_private_access(accounts, old, current, evidence)
    check_long_conclusion(accounts, current, evidence)
    check_scope_and_report_concurrently(db, accounts, old, evidence["topic"])
    print("R11 HTTP: three weeks without meetings, concurrent edits and submits, historical attribution, private sources,"
          " and 3998-character progress", flush=True)

    return prepare_browser(db, accounts, (old, middle, current), evidence)
