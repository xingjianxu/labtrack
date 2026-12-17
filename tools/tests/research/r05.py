"""Exercise personal topic attribution through the leased task API."""

from datetime import datetime
import json
import os
from pathlib import Path
import runpy
from urllib.parse import urlencode
from uuid import uuid4


TOOLS = Path(__file__).resolve().parents[2]
JOURNALS = runpy.run_path(str(TOOLS / "test-journals"))
MATERIALS = runpy.run_path(str(TOOLS / "test-task-materials"))
raw_request = MATERIALS["raw_request"]
fixture_pdf = MATERIALS["fixture_pdf"]
EXPECTED_MIGRATION = 32
TITLE = "R05 个人课题归属追溯"
DUE_DATE = "2029-10-15"
FILE_NAME = "r05-sample.pdf"
FILE_CONTENT = fixture_pdf("R05 original material")
BROWSER_STUDENT = "课题交办浏览器学生"

# The research runner loads the suite before starting the leased server.
file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
file_policies["task.student_material"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)


def personal_topic(advisor, student, title):
    return advisor.request("POST", "topics", {"ownerId": student.id, "title": title}, status=201)


def seed(binary, origin):
    accounts = JOURNALS["seed"](binary, origin)
    person = accounts.admin.request("POST", "people", {
        "name": BROWSER_STUDENT, "kind": "student", "advisorId": accounts.advisor.id,
    }, status=201)
    client, account_id = JOURNALS["fixtures"]["setup_account"](
        accounts.admin, origin, person["id"], person["version"], "task-topic-browser@example.test",
        complete_student=True,
    )
    accounts.browser_student = JOURNALS["Member"](client, person, account_id)
    return accounts


def list_tasks(actor, *, expected=None, **filters):
    suffix = "?" + urlencode(filters) if filters else ""
    return actor.request("GET", "tasks" + suffix, **(expected or {}))


def record_progress(student, path, text):
    return student.request("POST", path + "/logs", {"blocks": MATERIALS["document"](text)}, status=201)


def task_with_attachment(accounts, title):
    advisor, student = accounts.advisor.client, accounts.student.client
    created = advisor.request("POST", "tasks", {
        "assigneeId": accounts.student.id, "title": title, "dueDate": DUE_DATE,
    }, status=201)["task"]
    path = f"tasks/{created['id']}"
    student.request("POST", path + "/status", {"version": created["version"], "status": "in_progress"})
    record_progress(student, path, "关联前的实验结果")
    body, _ = raw_request(student, "POST", f"/api/file-owners/task/{created['id']}/student_material/files"
                          f"?filename={FILE_NAME}", 201, FILE_CONTENT)
    current = student.request("GET", path)
    submitted = student.request("POST", path + "/status", {
        "version": current["task"]["version"], "status": "pending_review",
    })
    resumed = student.request("POST", path + "/status", {
        "version": submitted["task"]["version"], "status": "in_progress",
    })
    student.request("POST", path + "/deadline-requests", {
        "version": resumed["task"]["version"], "requestedDueDate": "2029-10-22", "note": "保留待审改期",
    }, status=201)
    return path, f"/api/files/{json.loads(body)['id']}", advisor.request("GET", path)


def change_topic(actor, path, version, topic_id, **expected):
    return actor.request("POST", path + "/topic", {"version": version, "topicId": topic_id}, **expected)


def assert_preserved(before, after):
    for field in ("id", "title", "description", "priority", "status", "confirmation", "assignee",
                  "createdBy", "dueDate", "originalDueDate", "completedAt", "expectedOutcome"):
        assert after["task"][field] == before["task"][field], field
    for field in ("pendingDeadlineRequest", "submissions"):
        assert after.get(field) == before.get(field), field


def assert_independent(actor, detail):
    task = detail["task"]
    assert task["topicId"] is None and detail["topicPeriods"] == []
    assert all(event["topicId"] is None for event in detail["timeline"])
    assert task["id"] in {row["id"] for row in list_tasks(actor, independent="true")}


def assert_download(actor, file_url):
    body, _ = raw_request(actor, "GET", file_url, 200)
    assert body == FILE_CONTENT


def prepare_previous(_db, _origin, accounts):
    advisor, student = accounts.advisor.client, accounts.student.client
    old_title = "R05 升级前的同名任务与课题"
    topic_id = personal_topic(advisor, accounts.student, old_title)["id"]
    path, file_url, original = task_with_attachment(accounts, old_title)
    materials = advisor.request("GET", path + "/materials")
    notices = student.request("GET", "notifications")

    def verify():
        upgraded = advisor.request("GET", path)
        assert_preserved(original, upgraded)
        for field in ("version", "updatedAt"):
            assert upgraded["task"][field] == original["task"][field], field
        assert_independent(advisor, upgraded)
        assert upgraded["timeline"] == [{**event, "topicId": None} for event in original["timeline"]]
        assert advisor.request("GET", path + "/materials") == materials
        assert student.request("GET", "notifications") == notices
        assert list_tasks(advisor, topicId=topic_id) == []
        assert_download(student, file_url)
        raw_request(accounts.other.client, "GET", file_url, 404, code="NOT_FOUND")

        bound = change_topic(advisor, path, upgraded["task"]["version"], topic_id)
        assert_preserved(original, bound)
        assert bound["task"]["topicId"] == topic_id
        assert bound["task"]["version"] == original["task"]["version"] + 1
        assert bound["timeline"][:-1] == upgraded["timeline"]
        assert bound["timeline"][-1]["kind"] == "topic_changed" and bound["timeline"][-1]["topicId"] == topic_id
        [open_period] = bound["topicPeriods"]
        assert open_period["startedBy"]["id"] == accounts.advisor.id and open_period["endedAt"] is None
        assert student.request("GET", path)["task"]["topicId"] == topic_id
        accounts.other.client.request("GET", path, status=404, code="NOT_FOUND")
        raw_request(accounts.other.client, "GET", file_url, 404, code="NOT_FOUND")
        assert_download(student, file_url)

        detached = change_topic(advisor, path, bound["task"]["version"], None)
        assert_preserved(original, detached)
        assert detached["task"]["topicId"] is None
        assert detached["task"]["version"] == original["task"]["version"] + 2
        assert detached["timeline"][:-1] == bound["timeline"]
        unlink = detached["timeline"][-1]
        assert unlink["kind"] == "topic_changed" and unlink["topicId"] is None
        [closed_period] = detached["topicPeriods"]
        assert datetime.fromisoformat(closed_period["endedAt"]) == datetime.fromisoformat(unlink["occurredAt"])
        assert closed_period == {**open_period, "endedAt": closed_period["endedAt"], "endedBy": unlink["actor"]}
        assert closed_period["endedBy"]["id"] == accounts.advisor.id
        assert advisor.request("GET", path + "/materials") == {**materials, "taskVersion": detached["task"]["version"]}
        assert_download(student, file_url)
        assert list_tasks(advisor, topicId=topic_id) == []
        assert original["task"]["id"] in {task["id"] for task in list_tasks(student, independent="true")}
        print("R05 HTTP: 同名旧任务升级后保持独立，随后关联和解除仍保留期限、时间线、附件及权限", flush=True)

    return verify


def assert_private_topic(actor, topic):
    actor.request("GET", f"topics/{topic['id']}", status=404, code="NOT_FOUND")
    list_tasks(actor, topicId=topic["id"], expected={"status": 404, "code": "NOT_FOUND"})


def assert_hidden_history(detail, topics):
    assert detail["task"]["topicId"] is None and detail["topicPeriods"] == []
    payload = json.dumps(detail, ensure_ascii=False)
    for topic in topics:
        assert topic["title"] not in payload and topic["id"] not in payload


def check_link_and_handoff(accounts):
    advisor = accounts.advisor.client
    student, successor = accounts.student.client, accounts.other.client
    path, file_url, original = task_with_attachment(accounts, "R05 带期限与材料的独立任务")
    first = personal_topic(advisor, accounts.student, TITLE)
    second = personal_topic(advisor, accounts.student, "R05 后续个人课题")
    cross_person = personal_topic(advisor, accounts.other, "R05 另一执行人的个人课题")
    proposal = student.request("POST", "topics", {"title": "R05 待确认提议"}, status=201)
    topic_id = first["id"]
    task_id = original["task"]["id"]
    initial = original["task"]["version"]
    materials_path = path + "/materials"

    assert_independent(advisor, original)
    bound = change_topic(advisor, path, initial, topic_id)
    assert bound["task"]["topicId"] == topic_id and bound["task"]["version"] == initial + 1
    assert_preserved(original, bound)
    [start] = bound["topicPeriods"]
    linked = bound["timeline"][-1]
    assert start == {
        "topicId": topic_id, "topicTitle": first["title"], "startedAt": start["startedAt"],
        "endedAt": None, "startedBy": linked["actor"], "endedBy": None,
    }
    assert datetime.fromisoformat(start["startedAt"]) == datetime.fromisoformat(linked["occurredAt"])
    assert linked["kind"] == "topic_changed" and linked["topicId"] == topic_id
    assert linked["actor"]["id"] == accounts.advisor.id
    assert bound["timeline"][:-1] == original["timeline"]
    for actor in (advisor, student):
        [listed] = list_tasks(actor, topicId=topic_id)
        assert listed["id"] == task_id and listed["topicId"] == topic_id
        assert task_id not in {task["id"] for task in list_tasks(actor, independent="true")}
    assert_private_topic(successor, first)
    successor.request("GET", path, status=404, code="NOT_FOUND")
    successor.request("GET", materials_path, status=404, code="NOT_FOUND")
    raw_request(successor, "GET", file_url, 404, code="NOT_FOUND")
    assert_download(student, file_url)
    assert_hidden_history(accounts.admin.request("GET", path), (first, second))

    current = bound["task"]["version"]
    change_topic(advisor, path, initial, second["id"], status=409, code="STALE_VERSION")
    change_topic(advisor, path, current, cross_person["id"], status=403, code="FORBIDDEN")
    change_topic(advisor, path, current, proposal["id"], status=422, code="TASK_TOPIC_INELIGIBLE")
    change_topic(advisor, path, current, str(uuid4()), status=404, code="NOT_FOUND")
    for actor in (student, accounts.admin):
        change_topic(actor, path, current, None, status=403, code="FORBIDDEN")
    notices = student.request("GET", "notifications")
    assert change_topic(advisor, path, current, topic_id) == bound
    assert advisor.request("GET", path) == bound and student.request("GET", "notifications") == notices

    progress = record_progress(student, path, "关联期间的实验结果")
    before_move = advisor.request("GET", path)
    assert before_move["timeline"][-1]["topicId"] == topic_id
    assert before_move["timeline"][-1]["material"]["logId"] == progress["id"]
    snapshot = before_move["task"]["version"]
    rebound = change_topic(accounts.peer.client, path, snapshot, second["id"])
    change_topic(advisor, path, snapshot, None, status=409, code="STALE_VERSION")
    assert advisor.request("GET", path) == rebound
    assert_preserved(original, rebound)
    prior, current_period = rebound["topicPeriods"]
    assert prior["startedAt"] == start["startedAt"] and prior["endedAt"] == current_period["startedAt"]
    assert prior["endedBy"]["id"] == current_period["startedBy"]["id"] == accounts.peer.id
    assert current_period["topicId"] == second["id"]
    assert datetime.fromisoformat(current_period["startedAt"]) == datetime.fromisoformat(
        rebound["timeline"][-1]["occurredAt"]
    )
    assert datetime.fromisoformat(prior["startedAt"]) < datetime.fromisoformat(prior["endedAt"])
    assert list_tasks(advisor, topicId=topic_id) == []

    attached_materials = advisor.request("GET", materials_path)
    advisor.request("POST", path + "/reassign", {
        "version": rebound["task"]["version"], "assigneeId": accounts.other.id,
    }, status=409, code="TASK_TOPIC_DETACH_REQUIRED")
    assert advisor.request("GET", path) == rebound and advisor.request("GET", materials_path) == attached_materials

    detached = change_topic(advisor, path, rebound["task"]["version"], None)
    assert detached["task"]["topicId"] is None
    assert_preserved(original, detached)
    unlink_event = detached["timeline"][-1]
    assert unlink_event["kind"] == "topic_changed" and unlink_event["topicId"] is None
    historical, last = detached["topicPeriods"]
    assert historical == prior
    assert datetime.fromisoformat(last["endedAt"]) == datetime.fromisoformat(unlink_event["occurredAt"])
    assert last == {**current_period, "endedAt": last["endedAt"], "endedBy": unlink_event["actor"]}
    assert detached["timeline"][:-1] == rebound["timeline"]
    assert list_tasks(advisor, topicId=second["id"]) == []
    assert task_id in {task["id"] for task in list_tasks(student, independent="true")}
    detached_materials = advisor.request("GET", materials_path)
    for field in ("logs", "attachments"):
        assert detached_materials[field] == attached_materials[field]
    assert_download(student, file_url)

    record_progress(student, path, "解除后的独立实验结果")
    before_transfer = advisor.request("GET", path)
    assert before_transfer["timeline"][-1]["topicId"] is None
    transferred = advisor.request("POST", path + "/reassign", {
        "version": before_transfer["task"]["version"], "assigneeId": accounts.other.id,
    })
    assert transferred["task"]["assignee"]["id"] == accounts.other.id
    assert transferred["task"]["dueDate"] == DUE_DATE and transferred["task"]["status"] == "in_progress"
    assert transferred["submissions"] == original["submissions"] and "pendingDeadlineRequest" not in transferred
    assert transferred["topicPeriods"] == detached["topicPeriods"]
    assert transferred["timeline"][:-1] == before_transfer["timeline"]
    assert transferred["timeline"][-1]["kind"] == "reassigned" and transferred["timeline"][-1]["topicId"] is None
    assert_hidden_history(successor.request("GET", path), (first, second))
    for topic in (first, second):
        assert_private_topic(successor, topic)
    assert_download(successor, file_url)
    student.request("GET", path, status=404, code="NOT_FOUND")
    student.request("GET", materials_path, status=404, code="NOT_FOUND")
    raw_request(student, "GET", file_url, 404, code="NOT_FOUND")

    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": accounts.student.account_id})
    try:
        accounts.admin.request("GET", path, status=404, code="NOT_FOUND")
        raw_request(accounts.admin, "GET", file_url, 404, code="NOT_FOUND")
    finally:
        accounts.admin.request("DELETE", "session/impersonation")
    print("R05 HTTP: 关联、换课题、解除及转派的时间归属和当前材料权限一致", flush=True)
    return {"task": f"/{path}", "topic": f"/topics/{topic_id}", "title": original["task"]["title"],
            "topicTitle": first["title"], "file": file_url, "fileName": FILE_NAME}


def check_creation_and_departure(accounts):
    advisor, student = accounts.advisor.client, accounts.student.client
    active = personal_topic(advisor, accounts.student, "R05 从创建开始归属的课题")
    paused = personal_topic(advisor, accounts.student, "R05 暂停中的课题")
    advisor.request("POST", f"topics/{paused['id']}/decision", {"version": paused["version"], "action": "pause"})
    for actor, fields in ((advisor, {"assigneeId": accounts.student.id}), (student, {})):
        created = actor.request("POST", "tasks", {
            "title": "R05 创建即归类", "topicId": active["id"], **fields,
        }, status=201)
        [event] = created["timeline"]
        [period] = created["topicPeriods"]
        assert created["task"]["topicId"] == active["id"] == event["topicId"] == period["topicId"]
        assert event["kind"] == "created"
        assert datetime.fromisoformat(event["occurredAt"]) == datetime.fromisoformat(period["startedAt"])
        assert event["actor"] == period["startedBy"] and period["endedAt"] is None
        actor.request("POST", "tasks", {"title": "R05 暂停课题不可交办", "topicId": paused["id"], **fields},
                      status=422, code="TASK_TOPIC_INELIGIBLE")

    advisor.request("POST", "tasks", {
        "title": "R05 不能交办到他人课题", "assigneeId": accounts.other.id, "topicId": active["id"],
    }, status=403, code="FORBIDDEN")
    standalone = student.request("POST", "tasks", {"title": "R05 显式独立任务", "topicId": None}, status=201)
    assert_independent(student, standalone)
    list_tasks(advisor, topicId=active["id"], independent="true", expected={"status": 422, "code": "INVALID_FIELDS"})

    person_path = f"people/{accounts.student.id}"
    version = advisor.request("GET", person_path)["version"]
    advisor.request("POST", person_path + "/departure", {"version": version, "kind": "departed"}, status=204)
    path = f"tasks/{standalone['task']['id']}"
    change_topic(advisor, path, standalone["task"]["version"], active["id"], status=422,
                 code="ASSIGNEE_INELIGIBLE")
    path = f"tasks/{created['task']['id']}"
    detached = change_topic(advisor, path, created["task"]["version"], None)
    assert detached["task"]["topicId"] is None and detached["topicPeriods"][0]["endedAt"] is not None
    print("R05 HTTP: 创建时归属、无资格拒绝、离组后的显式解除均生效", flush=True)


def test_r05(_db, _origin, accounts):
    transferred = check_link_and_handoff(accounts)
    check_creation_and_departure(accounts)
    advisor = accounts.advisor.client
    previous = personal_topic(advisor, accounts.other, "R05 并发编辑原课题")
    replacement = personal_topic(advisor, accounts.other, "R05 并发编辑新课题")
    task = advisor.request("POST", "tasks", {
        "assigneeId": accounts.other.id, "title": "R05 双导师调整归属", "topicId": previous["id"],
    }, status=201)["task"]
    return {"transferred": transferred, "studentName": BROWSER_STUDENT,
            "studentId": accounts.browser_student.id, "successorName": accounts.other.person["name"],
            "concurrentEdit": {"task": f"/tasks/{task['id']}", "version": task["version"],
                               "previous": {"id": previous["id"], "title": previous["title"]},
                               "replacement": {"id": replacement["id"], "title": replacement["title"]}}}
