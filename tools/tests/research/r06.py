"""Exercise week planning and its task boundary through the isolated API."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import json
import os
from pathlib import Path
import runpy
from threading import Barrier
from urllib.parse import urlencode

from host_db import query


EXPECTED_MIGRATION = 33
WEEKS = ("2026-12-21", "2026-12-28", "2027-01-04")
PRIVATE_GOAL = "R06 私人实验的原定周目标"
PRIVATE_REASON = "R06 私人实验的失败原因"
PRIVATE_TASK_TITLE = "R06 跨年复测的正式任务"
BROWSER_TASK_TITLE = "R06 浏览器已有正式任务"
BLOCKED_GOAL = "R06 强制拒绝事项写入"
PLAN = "weekly-items"
MATERIALS = runpy.run_path(str(Path(__file__).resolve().parents[2] / "test-task-materials"))

# The acceptance runner imports this file before starting either leased server.
file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
file_policies["task.student_material"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)


def items(actor, week=None, student=None, **expectation):
    filters = {key: value for key, value in (("weekStart", week), ("studentId", student)) if value is not None}
    suffix = "?" + urlencode(filters) if filters else ""
    return actor.request("GET", PLAN + suffix, **expectation)


def create_item(actor, goal, week=WEEKS[0], **fields):
    return actor.request("POST", PLAN, {"weekStart": week, "goal": goal, **fields}, status=201)


def patch_item(actor, item, *, status=200, code=None, **fields):
    return actor.request("PATCH", f"{PLAN}/{item['id']}", {"version": item["version"], **fields},
                         status=status, code=code)


def carry(actor, item, *, status=201, code=None, **fields):
    return actor.request("POST", f"{PLAN}/{item['id']}/carry", {"version": item["version"], **fields},
                         status=status, code=code)


def create_task(actor, title, **fields):
    return actor.request("POST", "tasks", {"title": title, **fields}, status=201)["task"]


def task_path(task_id):
    return f"tasks/{task_id}"


def upload_material(actor, task_id, label):
    content = MATERIALS["fixture_pdf"](label)
    body, _ = MATERIALS["raw_request"](actor, "POST",
                                       f"/api/file-owners/task/{task_id}/student_material/files?filename={label}.pdf",
                                       201, content)
    return f"/api/files/{json.loads(body)['id']}", content


def prepare_previous(_db, _origin, accounts):
    student, advisor = accounts.student, accounts.advisor.client
    legacy = create_task(advisor, "R06 升级前导师交办的正式任务", assigneeId=student.id, dueDate="2027-01-20")
    path = task_path(legacy["id"])
    student.client.request("POST", path + "/status", {"version": legacy["version"], "status": "in_progress"})
    file_path, content = upload_material(student.client, legacy["id"], "r06-before-upgrade")
    before = student.client.request("GET", path)
    notices = student.client.request("GET", "notifications")

    def verify():
        assert student.client.request("GET", path) == before
        assert student.client.request("GET", "notifications") == notices
        assert MATERIALS["raw_request"](student.client, "GET", file_path, 200)[0] == content
        assert items(student.client, "2027-01-18") == []
        linked = create_item(student.client, "给旧任务安排一周目标", "2027-01-18", taskId=legacy["id"])
        assert linked["taskId"] == legacy["id"] and linked["taskLinked"]
        assert student.client.request("GET", path) == before
        MATERIALS["raw_request"](accounts.other.client, "GET", file_path, 404, code="NOT_FOUND")

    return verify


def persisted_counts(db):
    return query(db, """
        SELECT jsonb_build_object(
            'items', (SELECT count(*) FROM labtrack.weekly_item),
            'tasks', (SELECT count(*) FROM labtrack.task),
            'task_events', (SELECT count(*) FROM labtrack.task_event),
            'notifications', (SELECT count(*) FROM labtrack.notification),
            'successful_audits', (SELECT count(*) FROM labtrack.audit_event WHERE result = 'success'))
    """)


def check_creation(db, accounts, own_task):
    student, advisor, other = accounts.student.client, accounts.advisor.client, accounts.other.client
    before_tasks = student.request("GET", "tasks")
    independent = create_item(student, "R06 独立复核观察记录")
    assert independent["studentId"] == accounts.student.id and independent["weekStart"] == WEEKS[0]
    assert independent["taskId"] is None and not independent["taskLinked"]
    assert independent["goal"] == independent["originalGoal"] and independent["adjustments"] == []
    assert student.request("GET", "tasks") == before_tasks

    linked = create_item(student, PRIVATE_GOAL, dueDate="2026-12-24", taskId=own_task["id"])
    assert linked["taskId"] == own_task["id"] and linked["taskLinked"]
    assert student.request("GET", "tasks") == before_tasks

    new = {"title": "R06 正式工作与周计划同时建立", "expectedOutcome": "完整复核记录", "dueDate": "2027-01-09"}
    plan = {"weekStart": WEEKS[0], "goal": BLOCKED_GOAL, "dueDate": "2026-12-25", "newTask": new}
    before = persisted_counts(db)
    student.request("POST", PLAN, {**plan, "newTask": {"title": " "}}, status=422, code="INVALID_FIELDS")
    student.request("POST", PLAN, {**plan, "taskId": own_task["id"]}, status=422, code="INVALID_FIELDS")
    assert persisted_counts(db) == before

    # Force a failure at the plan insert after the valid task draft reaches the real endpoint.
    query(db, """
        ALTER TABLE labtrack.weekly_item ADD CONSTRAINT r06_reject_plan
        CHECK (goal <> 'R06 强制拒绝事项写入')
    """)
    try:
        advisor.request("POST", PLAN, {**plan, "studentId": accounts.student.id}, status=500, code="INTERNAL_ERROR")
        assert persisted_counts(db) == before, "Failed plan insert must roll back task, events, notifications, and audit"
    finally:
        query(db, "ALTER TABLE labtrack.weekly_item DROP CONSTRAINT r06_reject_plan")

    combined = student.request("POST", PLAN, plan, status=201)
    task = student.request("GET", task_path(combined["taskId"]))
    assert combined["taskLinked"] and combined["dueDate"] == plan["dueDate"]
    assert task["task"]["title"] == new["title"] and task["task"]["dueDate"] == new["dueDate"]
    assert task["task"]["expectedOutcome"] == new["expectedOutcome"]
    assert task["task"]["assignee"]["id"] == accounts.student.id
    assert task["task"]["status"] == "not_started" and task["task"]["confirmation"] == "pending"
    [entry] = task["timeline"]
    assert entry["kind"] == "created"

    assigned = create_item(advisor, "R06 导师同时交办与排期", studentId=accounts.other.id,
                           newTask={"title": "R06 导师新建的正式任务"})
    assigned_task = other.request("GET", task_path(assigned["taskId"]))["task"]
    assert assigned_task["assignee"]["id"] == accounts.other.id and assigned_task["confirmation"] == "confirmed"
    student.request("POST", PLAN, {"weekStart": WEEKS[0], "goal": "不得关联他人的任务", "taskId": assigned["taskId"]},
                    status=404, code="NOT_FOUND")
    return independent, linked


def check_calendar(student):
    today = date.fromisoformat(student.request("GET", "journals")["today"])
    monday = (today - timedelta(days=today.weekday())).isoformat()
    current = create_item(student, "R06 北京时间本周的计划", monday)
    this_week = items(student)
    assert current in this_week and this_week == items(student, monday)
    items(student, "2027-01-03", status=422, code="INVALID_FIELDS")
    student.request("POST", PLAN, {"weekStart": "2027-01-03", "goal": "不能以周日作为周标识"},
                    status=422, code="INVALID_FIELDS")


def check_carry(accounts, first, task_before):
    student, advisor = accounts.student.client, accounts.advisor.client
    tasks_before = student.request("GET", "tasks")
    adjusted = patch_item(advisor, first, goal="R06 临时加做基线实验", dueDate="2026-12-25")
    adjusted = patch_item(student, adjusted, goal="R06 加做基线和稳定性实验", dueDate=None)
    assert adjusted["originalGoal"] == PRIVATE_GOAL and adjusted["originalDueDate"] == "2026-12-24"
    assert [(part["goal"], part["dueDate"]) for part in adjusted["adjustments"]] == [
        ("R06 临时加做基线实验", "2026-12-25"), ("R06 加做基线和稳定性实验", None),
    ]
    patch_item(student, first, goal="不应覆盖导师和学生的调整", status=409, code="STALE_VERSION")
    first = patch_item(student, adjusted, result="partial", reason=PRIVATE_REASON)
    carry(student, first, weekStart=WEEKS[0], status=422, code="INVALID_FIELDS")
    for reason in ("延续不能替换已记录的未完成原因", None):
        carry(student, first, reason=reason, status=409, code="WEEK_ITEM_REASON_CONFLICT")
    assert first in items(student, WEEKS[0])
    assert all(item["previousId"] != first["id"] for item in items(student, WEEKS[1]))
    second = carry(student, first, goal="R06 假期前复核")
    assert second["weekStart"] == WEEKS[1] and second["previousId"] == first["id"]
    assert second["goal"] == second["originalGoal"] == "R06 假期前复核"
    assert second["dueDate"] is None and second["result"] is None
    carry(student, first, status=409, code="WEEK_ITEM_ALREADY_CARRIED")
    assert carry(student, first, goal=second["goal"], status=200) == second
    second = patch_item(student, second, result="incomplete", reason="R06 假期前设备不可用")

    payload = {"weekStart": WEEKS[2], "reason": second["reason"]}
    start = Barrier(2, timeout=5)

    def submit(actor):
        start.wait()
        item = carry(actor, second, status=(200, 201), **payload)
        return actor.status, item

    with ThreadPoolExecutor(max_workers=2) as workers:
        outcomes = list(workers.map(submit, (student, advisor)))
    assert sorted(status for status, _ in outcomes) == [200, 201]
    third = outcomes[0][1]
    assert outcomes[1][1] == third and third["weekStart"] == WEEKS[2]
    assert third["goal"] == second["goal"] and third["reason"] is None
    assert carry(student, second, status=200, **payload) == third
    carry(student, second, weekStart="2027-01-11", code="WEEK_ITEM_ALREADY_CARRIED", status=409)
    third = patch_item(student, third, result="completed", reason="R06 完成复测并记录观察")
    carry(student, third, status=409, code="WEEK_ITEM_CLOSED")

    task_id = task_before["task"]["id"]
    due_date = task_before["task"]["dueDate"]
    chain = [item for week in WEEKS for item in items(student, week) if item["taskId"] == task_id]
    after = student.request("GET", task_path(task_id))
    assert len(chain) == 3 and {item["taskId"] for item in chain} == {task_id}
    assert chain[2]["previousId"] == chain[1]["id"] and after["task"]["dueDate"] == due_date
    assert [(item["previousId"], item["nextId"]) for item in chain] == [
        (None, second["id"]), (first["id"], third["id"]), (second["id"], None),
    ]
    assert [(item["previousWeekStart"], item["nextWeekStart"], item["carryCount"]) for item in chain] == [
        (None, WEEKS[1], 0), (WEEKS[0], WEEKS[2], 1), (WEEKS[1], None, 2),
    ]
    assert [item["result"] for item in chain] == ["partial", "incomplete", "completed"]
    assert [item["reason"] for item in chain] == [PRIVATE_REASON, payload["reason"], "R06 完成复测并记录观察"]
    assert chain[0]["originalGoal"] == PRIVATE_GOAL and chain[0]["adjustments"] == adjusted["adjustments"]
    assert after == task_before and student.request("GET", "tasks") == tasks_before
    return chain[0]


def check_carry_adds_missing_reason(student):
    original = create_item(student, "R06 补记尚未填写的原因", "2027-02-01")
    assert original["reason"] is None
    reason = "R06 尚未获得实验所需样品"
    continued = carry(student, original, reason=reason)
    [retained] = [item for item in items(student, "2027-02-01") if item["id"] == original["id"]]
    assert retained["reason"] == reason and retained["nextId"] == continued["id"]
    assert continued["reason"] is None
    assert carry(student, original, reason=reason, status=200) == continued
    revised = patch_item(student, retained, reason="R06 样品已到，正在等待使用权限")
    carry(student, revised, reason=reason, status=409, code="WEEK_ITEM_REASON_CONFLICT")
    assert revised in items(student, "2027-02-01")
    assert carry(student, revised, status=200) == continued
    assert carry(student, original, reason=reason, status=200) == continued


def check_unavailable_task_links(accounts):
    student, advisor = accounts.student.client, accounts.advisor.client
    week, following = "2027-02-15", "2027-02-22"
    reassigned = create_task(student, "R06 后续转派的任务")
    transferred_plan = create_item(student, "R06 转派前关联", week, taskId=reassigned["id"])
    advisor.request("POST", task_path(reassigned["id"]) + "/reassign", {
        "version": reassigned["version"], "assigneeId": accounts.other.id,
    })

    reviewed = create_task(advisor, "R06 后续验收的任务", assigneeId=accounts.student.id)
    reviewed_plan = create_item(student, "R06 验收前关联", week, taskId=reviewed["id"])
    review_status = task_path(reviewed["id"]) + "/status"
    submission = student.request("POST", review_status, {"version": reviewed["version"], "status": "pending_review"})
    accepted = advisor.request("POST", review_status, {"version": submission["task"]["version"], "status": "completed"})
    assert accepted["task"]["status"] == "completed"

    declined = create_task(student, "R06 后续被不采纳的任务")
    declined_plan = create_item(student, "R06 不采纳前关联", week, taskId=declined["id"])
    [rejected] = advisor.request("POST", "tasks/confirmations", {"items": [{
        "taskId": declined["id"], "version": declined["version"], "decision": "decline", "note": "重复研究",
    }]})
    assert rejected["task"]["confirmation"] == "declined"

    before = items(student, week)
    unavailable = (transferred_plan, reviewed_plan, declined_plan)
    for item in unavailable:
        for actor in (student, advisor):
            carry(actor, item, status=404, code="NOT_FOUND")
    assert items(student, week) == before
    assert items(student, following) == []
    return {"week": week, "following": following,
            "items": [{"id": item["id"], "goal": item["goal"]} for item in unavailable]}


def check_deferral_and_conversion(accounts, independent):
    student = accounts.student.client
    cancelled = patch_item(student, independent, result="cancelled", reason="R06 取消重复的观察")
    assert cancelled in items(student, WEEKS[0]) and cancelled["result"] == "cancelled"
    carry(student, cancelled, status=409, code="WEEK_ITEM_CLOSED")

    pending = create_item(student, "R06 暂缓等待样品后再转正", "2027-01-11")
    before = student.request("GET", "tasks")
    postponed = patch_item(student, pending, deferred=True, reason="R06 等待原始样品")
    assert postponed["deferred"] and postponed["nextId"] is None and postponed["reason"] == "R06 等待原始样品"
    assert postponed in items(student, "2027-01-11")
    assert all(item["previousId"] != postponed["id"] for item in items(student, "2027-01-18"))
    assert student.request("GET", "tasks") == before

    cleared = patch_item(student, postponed, deferred=False, reason=None)
    converted = patch_item(student, cleared, newTask={"title": "R06 独立周目标转为正式任务"})
    assert converted["id"] == pending["id"] and converted["taskLinked"]
    assert not converted["deferred"] and converted["reason"] is None
    task = student.request("GET", task_path(converted["taskId"]))["task"]
    assert task["title"] == "R06 独立周目标转为正式任务" and task["confirmation"] == "pending"
    patch_item(student, converted, newTask={"title": "不允许重复转任务"}, status=409, code="WEEK_ITEM_LINK_LOCKED")


def check_privacy(origin, accounts, private_item, task):
    student, other, advisor = accounts.student, accounts.other, accounts.advisor.client
    for member in (student, other):
        path = f"people/{member.id}"
        details = accounts.admin.request("GET", path)
        accounts.admin.request("PATCH", path, {"version": details["version"], "advisorId": accounts.advisor.id})

    assert items(advisor, WEEKS[0], student.id) == items(student.client, WEEKS[0])
    items(type(student.client)(origin), WEEKS[0], student.id, status=401, code="UNAUTHENTICATED")
    own_plans = items(other.client, WEEKS[0])
    assert own_plans and all(item["studentId"] == other.id for item in own_plans)
    for response in (
        items(other.client, WEEKS[0], student.id, status=404, code="NOT_FOUND"),
        patch_item(other.client, private_item, goal="他人不得覆盖", status=404, code="NOT_FOUND"),
        carry(other.client, private_item, status=404, code="NOT_FOUND"),
        other.client.request("POST", PLAN, {"studentId": student.id, "weekStart": WEEKS[0], "goal": "他人不得增加"},
                             status=404, code="NOT_FOUND"),
        own_plans,
    ):
        serialized = json.dumps(response, ensure_ascii=False)
        assert all(text not in serialized for text in (private_item["id"], PRIVATE_GOAL, PRIVATE_REASON, PRIVATE_TASK_TITLE))
    for actor in (accounts.admin, accounts.secretary.client):
        items(actor, WEEKS[0], student.id, status=403, code="FORBIDDEN")

    peer = accounts.peer.client
    accounts.admin.request("PUT", f"admin/accounts/{accounts.peer.account_id}/roles/admin?version=1")
    peer.request("POST", "session/impersonation", {"targetAccountId": other.account_id})
    try:
        session = peer.request("GET", "session")
        assert session["real"]["personId"] == accounts.peer.id and session["effective"]["personId"] == other.id
        assert items(peer, WEEKS[0]) == own_plans
        items(peer, WEEKS[0], student.id, status=404, code="NOT_FOUND")
        patch_item(peer, private_item, goal="模拟身份也不能覆盖", status=404, code="NOT_FOUND")
    finally:
        peer.request("DELETE", "session/impersonation")

    task_id = task["id"]
    file_path, content = upload_material(student.client, task_id, "r06-private-attachment")
    raw_request = MATERIALS["raw_request"]
    assert raw_request(student.client, "GET", file_path, 200)[0] == content
    other.client.request("GET", task_path(task_id), status=404, code="NOT_FOUND")
    raw_request(other.client, "GET", file_path, 404, code="NOT_FOUND")

    current = advisor.request("GET", task_path(task_id))["task"]
    advisor.request("POST", task_path(task_id) + "/reassign", {"version": current["version"], "assigneeId": other.id})
    student.client.request("GET", task_path(task_id), status=404, code="NOT_FOUND")
    raw_request(student.client, "GET", file_path, 404, code="NOT_FOUND")
    [retained] = [item for item in items(student.client, WEEKS[0]) if item["id"] == private_item["id"]]
    assert retained == {**private_item, "taskId": None, "taskLinked": True}
    retry = carry(student.client, {**retained, "version": retained["version"] - 1},
                  goal="R06 假期前复核", status=200)
    assert retry["id"] == retained["nextId"] and retry["taskId"] is None and retry["taskLinked"]
    assert raw_request(other.client, "GET", file_path, 200)[0] == content
    items(other.client, WEEKS[0], student.id, status=404, code="NOT_FOUND")
    return {"path": "/" + task_path(task_id), "file": file_path, "title": PRIVATE_TASK_TITLE}


def test_r06(db, origin, accounts):
    student = accounts.student.client
    assert items(student, WEEKS[0]) == []
    task = create_task(student, PRIVATE_TASK_TITLE, dueDate="2027-01-22")
    task_before = student.request("POST", task_path(task["id"]) + "/status", {
        "version": task["version"], "status": "in_progress",
    })
    independent, linked = check_creation(db, accounts, task)
    check_calendar(student)
    private_item = check_carry(accounts, linked, task_before)
    check_carry_adds_missing_reason(student)
    unavailable = check_unavailable_task_links(accounts)
    check_deferral_and_conversion(accounts, independent)
    old_link = check_privacy(origin, accounts, private_item, task)
    browser_task = create_task(student, BROWSER_TASK_TITLE, dueDate="2027-01-23")
    print("R06 HTTP: creation paths, transactional rollback, private planning, task reassignment, and a unique three-week chain", flush=True)
    return {"studentId": accounts.student.id, "taskId": browser_task["id"], "taskTitle": BROWSER_TASK_TITLE,
            "weeks": WEEKS, "oldLink": old_link, "unavailable": unavailable}
