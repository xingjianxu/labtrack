"""Exercise topic membership through the leased research, task and file APIs."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, timedelta
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import runpy
from secrets import token_urlsafe
from threading import Barrier
from urllib.parse import urlencode
from uuid import uuid4


TOOLS = Path(__file__).resolve().parents[2]
JOURNALS = runpy.run_path(str(TOOLS / "test-journals"))
MATERIALS = runpy.run_path(str(TOOLS / "test-task-materials"))
journal_links = runpy.run_path(str(Path(__file__).with_name("r07.py")))
raw_request = MATERIALS["raw_request"]
pdf = MATERIALS["fixture_pdf"]
document = MATERIALS["document"]

EXPECTED_MIGRATION = 35
MISSING = {"status": 404, "code": "NOT_FOUND"}
FORBIDDEN = {"status": 403, "code": "FORBIDDEN"}
STALE = {"status": 409, "code": "STALE_VERSION"}
FIRST_LOG = "R08 第一版公开任务进展"
SECOND_LOG = "R08 第二版公开任务进展"
PRIVATE_JOURNAL = "r08privatejournal 校准误差私人记录"
PRIVATE_COMMENT = "R08 仅导师和日志作者可读的留言"
PRIVATE_PLAN = "R08 仅本人和导师可读的周计划"

# Apply the same upload policy to the historical and current leased servers.
file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
for purpose in ("student_material", "advisor_reference"):
    file_policies[f"task.{purpose}"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)


@dataclass(frozen=True)
class Attachment:
    id: str
    filename: str
    payload: bytes

    @property
    def url(self):
        return f"/api/files/{self.id}"


def seed(binary, origin):
    accounts = JOURNALS["seed"](binary, origin)
    identity = JOURNALS["identity"]
    for actor, name in (("third", "学生丙"), ("fourth", "学生丁"), ("browser_reader", "浏览器协作学生")):
        person = identity["create"](
            accounts.admin, name, "student", studentNumber=f"R08-{actor}", degree="academic_master",
            enrollmentMonth="2026-09", phone="13800001234", homeAddress="测试街道",
        )
        email, password = f"r08-{actor}@example.test", token_urlsafe(18)
        opened = identity["open_account"](accounts.admin, person, email)
        client = identity["Client"](origin)
        client.request("POST", "password-setup", identity["setup_payload"](opened, password, origin), status=204)
        identity["login"](client, email, password, person["id"], "full")
        setattr(accounts, actor, JOURNALS["Member"](client, person, opened["account"]["id"]))
        if actor == "fourth":
            accounts.fourth_login = email, password
    return accounts


def create_topic(advisor, owner, title):
    return advisor.request("POST", "topics", {"ownerId": owner.id, "title": title}, status=201)


def create_task(advisor, assignee, title, topic=None, **expected):
    body = {"assigneeId": assignee.id, "title": title}
    if topic:
        body["topicId"] = topic["id"]
    return advisor.request("POST", "tasks", body, **(expected or {"status": 201}))


def task_path(task):
    return f"tasks/{task['id']}"


def task_details(actor, task):
    return actor.request("GET", task_path(task))


def transition(actor, task, state):
    return actor.request("POST", task_path(task) + "/status", {
        "version": task_details(actor, task)["task"]["version"], "status": state,
    })


def log_path(task, log):
    return task_path(task) + f"/logs/{log['id']}"


def add_log(actor, task, blocks):
    return actor.request("POST", task_path(task) + "/logs", {"blocks": blocks}, status=201)


def owner_files(task, purpose):
    return f"/api/file-owners/task/{task['id']}/{purpose}/files"


def upload(actor, task, purpose, label, replaces=None):
    endpoint = owner_files(task, purpose)
    filename, payload = f"{label}.pdf", pdf(label)
    method, status = ("PUT", 200) if replaces else ("POST", 201)
    if replaces:
        endpoint += f"/{replaces.id}"
    raw, _ = raw_request(actor, method, f"{endpoint}?filename={filename}", status, payload)
    file = json.loads(raw)
    assert file["filename"] == filename
    return Attachment(file["id"], filename, payload)


def assert_download(actor, file):
    raw, _ = raw_request(actor, "GET", file.url, 200)
    assert raw == file.payload, file.filename


def completed_materials(advisor, assignee, topic, title, label, *, retain_retired=True):
    student = assignee.client
    task = create_task(advisor, assignee, title, topic)["task"]
    transition(student, task, "in_progress")
    student_file = upload(student, task, "student_material", f"{label}-student")
    first = document(FIRST_LOG)
    if retain_retired:
        first += [{"type": "file", "props": {"url": student_file.url}}]
    log = add_log(student, task, first)
    assert student.request("PATCH", log_path(task, log), {"version": 1, "blocks": document(SECOND_LOG)})["version"] == 2
    if retain_retired:
        retained = student_file
        student_file = upload(student, task, "student_material", f"{label}-student-current", replaces=retained)
    else:
        retained = None
    advisor_file = upload(advisor, task, "advisor_reference", f"{label}-advisor")
    transition(student, task, "pending_review")
    finished = transition(advisor, task, "completed")
    assert finished["task"]["completedAt"] and finished["task"]["assignee"]["id"] == assignee.id
    return finished["task"], log, first, student_file, advisor_file, retained


def members_path(topic):
    return f"topics/{topic['id']}/members"


def ids(entries):
    return [entry["id"] for entry in entries]


def preview(actor, topic, action, target, **expected):
    return actor.request("POST", members_path(topic) + "/preview", {
        "action": action, "studentId": target.id,
    }, **expected)


def confirm(actor, topic, action, target, scope, *, handoffs=(), **expected):
    return actor.request("POST", members_path(topic), {
        "action": action, "studentId": target.id, "scopeVersion": scope["scopeVersion"],
        "handoffs": [{"taskId": task["id"], "assigneeId": target_id} for task, target_id in handoffs],
    }, **expected)


def change_members(advisor, topic, action, target, *, handoffs=()):
    scope = preview(advisor, topic, action, target)
    return confirm(advisor, topic, action, target, scope, handoffs=handoffs)


def assert_task_hidden(actor, task, log=None, files=(), **expected):
    denial = expected or MISSING
    path = task_path(task)
    protected = [path, path + "/materials", path + "/journal-links"]
    if log:
        protected.append(log_path(task, log) + "/versions")
    for target in protected:
        body = actor.request("GET", target, **denial)
        assert task["title"] not in json.dumps(body, ensure_ascii=False), target
    actor.request("POST", path + "/status", {"version": task["version"], "status": "pending_review"}, **denial)
    for file in files:
        raw_request(actor, "GET", file.url, 404, code="NOT_FOUND")


def assert_read_only(advisor, actor, task, log, student_file, advisor_file=None):
    path = task_path(task)
    prior = task_details(advisor, task)
    version = prior["task"]["version"]
    read = task_details(actor, task)
    assert read["timeline"] == prior["timeline"]
    assert read["task"]["permissions"]["transitions"] == []
    assert not read["task"]["permissions"]["edit"]
    assert not read["task"]["permissions"]["editTopic"]
    materials = actor.request("GET", path + "/materials")
    assert not any(materials["permissions"].values()), materials["permissions"]
    assert not any(entry["manage"] for entry in materials["attachments"])
    claimed_log = next(entry for entry in materials["logs"] if entry["id"] == log["id"])
    assert not claimed_log["permissions"]["edit"] and not claimed_log["permissions"]["delete"]

    for method, endpoint, payload in (
        ("POST", path + "/status", {"version": version, "status": "pending_review"}),
        ("POST", path + "/deadline-requests", {"version": version, "requestedDueDate": "2029-10-22"}),
        ("PATCH", path, {"version": version, "title": "读者不得修改"}),
        ("POST", path + "/topic", {"version": version, "topicId": None}),
        ("POST", path + "/logs", {"blocks": document("读者不得新增")}),
        ("PATCH", log_path(task, log), {"version": claimed_log["version"], "blocks": document("读者不得编辑")}),
        ("DELETE", log_path(task, log) + f"?version={claimed_log['version']}", None),
        ("DELETE", log_path(task, log) + "/versions/1", None),
    ):
        actor.request(method, endpoint, payload, **FORBIDDEN)
    for purpose, file in (("student_material", student_file), ("advisor_reference", advisor_file)):
        endpoint = owner_files(task, purpose)
        raw_request(actor, "POST", endpoint + "?filename=denied.pdf", 403, pdf("deny create"), code="FORBIDDEN")
        if file:
            raw_request(actor, "PUT", f"{endpoint}/{file.id}?filename=denied.pdf",
                        403, pdf("deny replace"), code="FORBIDDEN")
            raw_request(actor, "DELETE", f"{endpoint}/{file.id}", 403, code="FORBIDDEN")
    assert task_details(advisor, task) == prior, path
    assert actor.request("GET", path + "/materials") == materials


def assert_histories(actor, subject, task, event_id, log, *, visible):
    activity = actor.request("GET", f"people/{subject.id}/activity")["entries"]
    history = actor.request("GET", f"people/{subject.id}/research")["entries"]
    for entries in (activity, history):
        if visible:
            assert {event_id, log["id"]} <= set(ids(entries)), entries
        else:
            assert {event_id, log["id"]}.isdisjoint(ids(entries)), entries
            serialized = json.dumps(entries, ensure_ascii=False)
            assert task["id"] not in serialized and task["title"] not in serialized


def task_receipts(actor, task):
    return {
        item["id"]: item for item in actor.request("GET", "notifications")["items"]
        if item["source"] == {"kind": "task", "id": task["id"]}
    }


def assert_revoked_receipts(actor, prior_receipts, task, *private_values):
    items = {item["id"]: item for item in actor.request("GET", "notifications")["items"]}
    assert prior_receipts and set(prior_receipts) <= set(items)
    for receipt in prior_receipts.values():
        item = items[receipt["id"]]
        assert item["source"] is None and item["message"]
        serialized = json.dumps(item, ensure_ascii=False)
        assert all(value not in serialized for value in (task["id"], task["title"], *private_values)), item


def prepare_previous(_db, _origin, accounts):
    advisor, owner, reader = accounts.advisor.client, accounts.student, accounts.other
    topic = create_topic(advisor, owner, "R08 升级前已有的个人课题")
    task, log, first, student_file, advisor_file, retired = completed_materials(
        advisor, owner, topic, "R08 升级前已验收的任务", "r08-legacy",
    )
    before = task_details(owner.client, task)
    versions = owner.client.request("GET", log_path(task, log) + "/versions")
    notices = task_receipts(owner.client, task)
    assert notices and versions[0]["blocks"] == first

    def verify():
        after = task_details(owner.client, task)
        assert after == before, "membership migration modified the old task, timeline or permissions"
        assert owner.client.request("GET", log_path(task, log) + "/versions") == versions
        assert task_receipts(owner.client, task) == notices
        assert ids(advisor.request("GET", members_path(topic))) == [owner.id]
        assert_task_hidden(reader.client, task, log, (student_file, advisor_file, retired))

        assert ids(change_members(advisor, topic, "add", reader)) == sorted([owner.id, reader.id])
        assert reader.client.request("GET", log_path(task, log) + "/versions") == versions
        for file in (student_file, advisor_file, retired):
            assert_download(reader.client, file)
        assert ids(change_members(advisor, topic, "remove", reader)) == [owner.id]
        assert_task_hidden(reader.client, task, log, (student_file, advisor_file, retired))

    return verify


def check_initial_read(origin, accounts, topic, completed):
    advisor, owner, member = accounts.advisor.client, accounts.student, accounts.other
    task, log, first, student_file, advisor_file, retired = completed
    actor = member.client
    reference_path = log_path(task, log) + "/versions"
    activity_path = f"people/{owner.id}/activity"

    assert actor.request("GET", "tasks") == []
    actor.request("GET", f"topics/{topic['id']}", **MISSING)
    actor.request("GET", members_path(topic), **MISSING)
    actor.request("GET", f"tasks?topicId={topic['id']}", **MISSING)
    assert_task_hidden(actor, task, log, (student_file, advisor_file, retired))
    assert log["id"] not in ids(actor.request("GET", activity_path)["entries"])
    anonymous = type(actor)(origin)
    preview(anonymous, topic, "add", member, status=401, code="UNAUTHENTICATED")
    for unauthorized in (accounts.admin, owner.client, actor, accounts.secretary.client):
        preview(unauthorized, topic, "add", member, **FORBIDDEN)
        unauthorized.request("GET", members_path(topic) + "/management", **FORBIDDEN)

    first_preview = preview(advisor, topic, "add", member)
    assert re.fullmatch(r"[0-9a-f]{64}", first_preview["scopeVersion"])
    expected_members = sorted([{"id": student.id, "name": student.person["name"]} for student in (owner, member)],
                              key=lambda student: student["id"])
    assert first_preview == {
        "scopeVersion": first_preview["scopeVersion"], "memberIds": sorted([owner.id, member.id]),
        "members": expected_members, "inactiveMembers": [], "taskIds": [task["id"]],
        "tasks": [{field: task[field] for field in ("id", "title", "version")}], "handoffTaskIds": [],
        "logCount": 1, "logVersionCount": 2, "attachmentCount": 3, "discussionCount": 0,
    }
    for unauthorized in (accounts.admin, owner.client, actor, accounts.secretary.client):
        confirm(unauthorized, topic, "add", member, first_preview, **FORBIDDEN)

    accounts.admin.request("PUT", f"admin/accounts/{accounts.peer.account_id}/roles/admin?version=1")
    peer = accounts.peer.client
    peer.request("POST", "session/impersonation", {"targetAccountId": owner.account_id})
    try:
        preview(peer, topic, "add", member, **FORBIDDEN)
        confirm(peer, topic, "add", member, first_preview, **FORBIDDEN)
    finally:
        peer.request("DELETE", "session/impersonation")

    new_advisor_file = upload(advisor, task, "advisor_reference", "r08-equal-replacement", replaces=advisor_file)
    assert new_advisor_file.id != advisor_file.id
    confirm(advisor, topic, "add", member, first_preview, **STALE)
    assert ids(advisor.request("GET", members_path(topic))) == [owner.id]
    assert_task_hidden(actor, task, log, (student_file, new_advisor_file, retired))
    second_preview = preview(advisor, topic, "add", member)
    assert second_preview["scopeVersion"] != first_preview["scopeVersion"]
    assert second_preview["attachmentCount"] == first_preview["attachmentCount"]
    assert second_preview["taskIds"] == first_preview["taskIds"] and second_preview["memberIds"] == first_preview["memberIds"]
    assert ids(confirm(advisor, topic, "add", member, second_preview)) == sorted([owner.id, member.id])

    assert topic["id"] in ids(actor.request("GET", "topics"))
    assert actor.request("GET", f"topics/{topic['id']}")["title"] == topic["title"]
    assert ids(actor.request("GET", members_path(topic))) == sorted([owner.id, member.id])
    actor.request("GET", members_path(topic) + "/management", **FORBIDDEN)
    assert ids(actor.request("GET", f"tasks?topicId={topic['id']}")) == [task["id"]]
    assert ids(actor.request("GET", "tasks")) == [task["id"]]
    detail = task_details(actor, task)
    assert detail["task"]["assignee"]["id"] == owner.id
    event_ids = {event["id"] for event in detail["timeline"] if event["kind"] == "status_changed"}
    assert event_ids and {log["id"], *event_ids} <= set(ids(actor.request("GET", activity_path)["entries"]))
    versions = actor.request("GET", reference_path)
    assert [version["version"] for version in versions] == [1, 2]
    assert [version["blocks"] for version in versions] == [first, document(SECOND_LOG)]
    assert all(version["author"]["id"] == owner.id for version in versions)
    attachments = actor.request("GET", task_path(task) + "/materials")["attachments"]
    assert {entry["file"]["id"] for entry in attachments} == {student_file.id, new_advisor_file.id}
    for file in (student_file, new_advisor_file, retired):
        assert_download(actor, file)
    raw_request(actor, "GET", advisor_file.url, 404, code="NOT_FOUND")
    assert_read_only(advisor, actor, task, log, student_file, new_advisor_file)

    later = upload(advisor, task, "advisor_reference", "r08-after-join")
    assert later.id in {item["file"]["id"] for item in actor.request("GET", task_path(task) + "/materials")["attachments"]}
    assert_download(actor, later)
    print("R08 HTTP: 无任务成员可读已结任务、两版日志、历史引用及新老师附件，旧等量替换预览失效", flush=True)
    return student_file, new_advisor_file, retired, later


def compare_member_scopes(origin, accounts, topic):
    advisor = accounts.advisor.client
    owner, reader, replacement, candidate = accounts.student, accounts.other, accounts.third, accounts.fourth
    previous = preview(advisor, topic, "add", candidate)
    change_members(advisor, topic, "remove", reader)
    change_members(advisor, topic, "add", replacement)
    confirm(advisor, topic, "add", candidate, previous, **STALE)
    assert ids(advisor.request("GET", members_path(topic))) == sorted([owner.id, replacement.id])
    current = preview(advisor, topic, "add", candidate)
    assert len(previous["memberIds"]) == len(current["memberIds"])
    assert set(previous["memberIds"]) ^ set(current["memberIds"]) == {reader.id, replacement.id}
    assert current["scopeVersion"] != previous["scopeVersion"]

    # Commit two previews of the same scope together. Exactly one can expand it.
    other_scope = preview(advisor, topic, "add", reader)
    competing_advisor = journal_links["alternate_client"](origin, advisor)
    ready = Barrier(2, timeout=5)

    def attempt(actor, target, scope):
        ready.wait()
        response = confirm(actor, topic, "add", target, scope, status=(200, 409))
        return actor.status, response, target

    with ThreadPoolExecutor(max_workers=2) as workers:
        attempts = [
            workers.submit(attempt, advisor, candidate, current),
            workers.submit(attempt, competing_advisor, reader, other_scope),
        ]
    results = sorted((attempt.result() for attempt in attempts), key=lambda result: result[0])
    (success, applied, winner), (rejected, conflict, loser) = results
    assert (success, rejected) == (200, 409) and conflict["code"] == STALE["code"], results
    expected = sorted([owner.id, replacement.id, winner.id])
    assert ids(applied) == ids(advisor.request("GET", members_path(topic))) == expected
    assert ids(change_members(advisor, topic, "add", loser)) == sorted([*expected, loser.id])
    print("R08 HTTP: 等量更换成员阻止旧确认，两次并发增员只生效一个", flush=True)


def seed_private_sources(accounts, member, task):
    advisor, actor = accounts.advisor.client, member.client
    today = date.fromisoformat(actor.request("GET", "journals")["today"])
    day = today - timedelta(days=2)
    path = journal_links["journal_path"](member, day)
    request_id, _ = journal_links["request_window"](actor, path)
    revision = journal_links["approve_window"](advisor, path, request_id)
    saved = journal_links["save"](actor, path, revision, document(PRIVATE_JOURNAL))
    linked = journal_links["set_links"](actor, path, saved["revision"], [task["id"]])
    journal_links["finish_window"](actor, path, linked["revision"])
    advisor.request("POST", path + "/comments", {"text": PRIVATE_COMMENT})

    week = today - timedelta(days=today.weekday())
    plan = actor.request("POST", "weekly-items", {
        "weekStart": str(week), "goal": PRIVATE_PLAN, "taskId": task["id"],
    }, status=201)
    return path, day, week, plan


def check_private_reader(reader, owner, task, private):
    path, day, week, plan = private
    detail = reader.request("GET", path, **MISSING)
    links = reader.request("GET", path + "/tasks", **MISSING)
    reader.request("PUT", path + "/tasks", {"revision": 0, "taskIds": [task["id"]]}, **MISSING)
    assert reader.request("GET", task_path(task) + "/journal-links") == []
    result = reader.request("GET", "journals?" + urlencode({"q": PRIVATE_JOURNAL}))
    assert result["items"] == [] and result["total"] == 0
    assert owner.id not in ids(result["students"])
    plan_list = reader.request("GET", "weekly-items?" + urlencode({"weekStart": week, "studentId": owner.id}), **MISSING)
    reader.request("PATCH", f"weekly-items/{plan['id']}", {"version": plan["version"], "goal": "禁止改写"}, **MISSING)
    reader.request("POST", f"weekly-items/{plan['id']}/carry", {"version": plan["version"]}, **MISSING)
    research = reader.request("GET", f"people/{owner.id}/research", **FORBIDDEN)
    for response in (detail, links, result, plan_list, research):
        serialized = json.dumps(response, ensure_ascii=False)
        assert all(secret not in serialized for secret in (
            str(day), PRIVATE_JOURNAL, PRIVATE_COMMENT, PRIVATE_PLAN, plan["id"],
        )), response


def check_transfer_and_removal(accounts, topic, original_finished, original_files):
    advisor = accounts.advisor.client
    owner, author, successor, nonmember = accounts.student, accounts.other, accounts.third, accounts.browser_reader
    actor = author.client
    create_task(advisor, nonmember, "R08 不得指派给非课题成员", topic, **FORBIDDEN)
    task = create_task(advisor, author, "R08 collaborative-active 转派后可读的任务", topic)["task"]
    started = transition(actor, task, "in_progress")
    status_event = started["timeline"][-1]["id"]
    log = add_log(actor, task, document("R08 加入后由协作者新增的日志"))
    student_file = upload(actor, task, "student_material", "r08-student-after-join")
    advisor_file = upload(advisor, task, "advisor_reference", "r08-advisor-before-handoff")
    assert_download(owner.client, student_file)
    assert log["id"] in ids(owner.client.request("GET", task_path(task) + "/materials")["logs"])

    private = seed_private_sources(accounts, author, task)
    journal, day, week, plan = private
    check_private_reader(owner.client, author, task, private)
    expected_link = [{"studentId": author.id, "date": str(day)}]
    for privileged in (actor, advisor):
        assert privileged.request("GET", task_path(task) + "/journal-links") == expected_link
    assert_histories(actor, author, task, status_event, log, visible=True)
    transfer_before = task_details(advisor, task)
    transfer_path = task_path(task) + "/reassign"
    advisor.request("POST", transfer_path, {
        "version": transfer_before["task"]["version"], "assigneeId": nonmember.id,
    }, status=422, code="TASK_TOPIC_MEMBER_REQUIRED")
    assert task_details(advisor, task) == transfer_before
    transferred = advisor.request("POST", transfer_path, {
        "version": transfer_before["task"]["version"], "assigneeId": successor.id,
    })
    assert transferred["task"]["assignee"]["id"] == successor.id
    assert transferred["task"]["status"] == "in_progress" and transferred["task"]["topicId"] == topic["id"]
    assert transferred["timeline"][:-1] == transfer_before["timeline"]
    assert transferred["timeline"][-1]["kind"] == "reassigned"
    assert_read_only(advisor, actor, task, log, student_file, advisor_file)
    assert_download(actor, student_file)
    assert task_receipts(actor, task)
    assert_histories(actor, author, task, status_event, log, visible=True)
    assert actor.request("GET", task_path(task) + "/journal-links") == expected_link
    assert actor.request("GET", journal + "/tasks") == {"taskIds": [task["id"]]}
    assert actor.request("GET", journal)["versions"][-1]["taskIds"] == [task["id"]]
    [own_plan] = actor.request("GET", f"weekly-items?weekStart={week}")
    assert own_plan["id"] == plan["id"] and own_plan["taskId"] == task["id"] and own_plan["taskLinked"]
    check_private_reader(successor.client, author, task, private)
    added = add_log(successor.client, task, document("R08 转派后新执行人补记"))
    assert added["id"] in ids(actor.request("GET", task_path(task) + "/materials")["logs"])

    followup = (week + timedelta(days=7)).isoformat()
    actor.request("POST", f"weekly-items/{plan['id']}/carry", {"version": plan["version"]}, **MISSING)
    actor.request("POST", "weekly-items", {"weekStart": followup, "goal": "不得关联只读任务", "taskId": task["id"]},
                  **MISSING)
    assert actor.request("GET", f"weekly-items?weekStart={followup}") == []
    empty_journal = journal_links["journal_path"](author, day + timedelta(days=1))
    apply_id, _ = journal_links["request_window"](actor, empty_journal)
    revision = journal_links["approve_window"](advisor, empty_journal, apply_id)
    journal_links["set_links"](actor, empty_journal, revision, [task["id"]], status=422, code="INVALID_FIELDS")
    assert actor.request("GET", empty_journal + "/tasks") == {"taskIds": []}

    completed_task, completed_log, _, finished_student, finished_advisor, retired = completed_materials(
        advisor, author, topic, "R08 已结任务的历史执行人退出", "r08-completed-author",
    )
    to_reassign = create_task(advisor, author, "R08 移出时必须转派未结任务", topic)["task"]
    to_detach = create_task(advisor, author, "R08 移出时解除另一项任务归属", topic)["task"]
    deadline = actor.request("POST", task_path(to_reassign) + "/deadline-requests", {
        "version": to_reassign["version"], "requestedDueDate": "2029-10-22",
    }, status=201)["pendingDeadlineRequest"]
    completed_receipts = task_receipts(actor, completed_task)
    transferred_receipts = task_receipts(actor, task)
    visible_ids = ids(advisor.request("GET", members_path(topic)))
    original = [task_details(advisor, item) for item in (to_reassign, to_detach, completed_task)]
    scope = preview(advisor, topic, "remove", author)
    assert {item["id"] for item in (to_reassign, to_detach, completed_task, task)} <= set(scope["taskIds"])
    assert scope["handoffTaskIds"] == sorted([to_reassign["id"], to_detach["id"]])
    confirm(advisor, topic, "remove", author, scope, handoffs=((to_reassign, successor.id),),
            status=409, code="TOPIC_HANDOFF_REQUIRED")
    first, second = sorted((to_reassign, to_detach), key=lambda item: item["id"])
    confirm(advisor, topic, "remove", author, scope,
            handoffs=((first, successor.id), (second, nonmember.id)), status=422, code="TASK_TOPIC_MEMBER_REQUIRED")
    assert [task_details(advisor, item) for item in (to_reassign, to_detach, completed_task)] == original
    assert ids(advisor.request("GET", members_path(topic))) == visible_ids
    assert_download(actor, retired)

    remaining = confirm(advisor, topic, "remove", author, scope,
                        handoffs=((to_reassign, successor.id), (to_detach, None)))
    assert ids(remaining) == [student for student in visible_ids if student != author.id]
    moved = task_details(successor.client, to_reassign)
    assert moved["task"]["assignee"]["id"] == successor.id and moved["task"]["topicId"] == topic["id"]
    assert moved["task"]["status"] == original[0]["task"]["status"]
    assert "pendingDeadlineRequest" not in moved
    handoff_event = next(event for event in moved["timeline"] if event["kind"] == "reassigned")
    assert handoff_event["reassignment"]["closedRequestId"] == deadline["id"]
    detached = task_details(actor, to_detach)
    assert detached["task"]["topicId"] is None and detached["task"]["assignee"]["id"] == author.id
    assert detached["task"]["status"] == original[1]["task"]["status"]
    assert task_details(advisor, completed_task) == original[2], "退出不能改写已结任务历史"

    actor.request("GET", f"topics/{topic['id']}", **MISSING)
    actor.request("GET", f"tasks?topicId={topic['id']}", **MISSING)
    assert {completed_task["id"], task["id"], original_finished[0]["id"]}.isdisjoint(ids(actor.request("GET", "tasks")))
    assert_task_hidden(actor, original_finished[0], original_finished[1], original_files)
    assert_task_hidden(actor, completed_task, completed_log, (finished_student, finished_advisor, retired))
    assert_task_hidden(actor, task, log, (student_file, advisor_file))
    others_activity = actor.request("GET", f"people/{owner.id}/activity")
    assert original_finished[0]["id"] not in json.dumps(others_activity, ensure_ascii=False)
    assert_revoked_receipts(actor, completed_receipts, completed_task, FIRST_LOG, SECOND_LOG)
    assert_revoked_receipts(actor, transferred_receipts, task, PRIVATE_JOURNAL, PRIVATE_COMMENT, PRIVATE_PLAN)
    assert_histories(actor, author, task, status_event, log, visible=False)
    assert_histories(advisor, author, task, status_event, log, visible=True)
    assert actor.request("GET", journal + "/tasks") == {"taskIds": []}
    assert actor.request("GET", journal)["versions"][-1]["taskIds"] == []
    assert advisor.request("GET", task_path(task) + "/journal-links") == expected_link
    [redacted_plan] = actor.request("GET", f"weekly-items?weekStart={week}")
    assert redacted_plan == {**own_plan, "taskId": None}
    assert_download(successor.client, retired)
    print("R08 HTTP: 转派、只读与原作者归档，未完整交接回滚，移出后历史任务、附件、通知和关联撤权", flush=True)


def check_attribution_and_independent(accounts, topic):
    advisor, owner, candidate = accounts.advisor.client, accounts.student, accounts.other
    task = create_task(advisor, owner, "R08 独立任务不可跳过共享范围确认")["task"]
    started = transition(owner.client, task, "in_progress")
    log = add_log(owner.client, task, document("R08 尚未经确认的独立材料"))
    file = upload(owner.client, task, "student_material", "r08-independent")
    before = task_details(advisor, task)
    advisor.request("POST", task_path(task) + "/topic", {
        "version": before["task"]["version"], "topicId": topic["id"],
    }, status=409, code="TASK_TOPIC_SCOPE_CONFIRMATION_REQUIRED")
    assert task_details(advisor, task) == before
    assert_task_hidden(accounts.third.client, task, log, (file,))
    handed_off = advisor.request("POST", task_path(task) + "/reassign", {
        "version": before["task"]["version"], "assigneeId": candidate.id,
    })
    assert handed_off["task"]["topicId"] is None and handed_off["task"]["assignee"]["id"] == candidate.id
    assert_task_hidden(owner.client, task, log, (file,))
    assert_histories(owner.client, owner, task, started["timeline"][-1]["id"], log, visible=False)
    assert_download(candidate.client, file)
    print("R08 HTTP: 现有归属入口拒绝绕过扩权确认，独立任务按原转派规则撤权", flush=True)


def check_last_collaborator_removal(accounts):
    advisor, owner, former = accounts.advisor.client, accounts.student, accounts.other
    topic = create_topic(advisor, owner, "R08 移出最后一位协作者的课题")
    change_members(advisor, topic, "add", former)
    finished, finished_log, _, student_file, advisor_file, retired = completed_materials(
        advisor, former, topic, "R08 最新名单只有负责人且保留原执行人", "r08-last-collaborator",
    )
    assert ids(change_members(advisor, topic, "remove", former)) == [owner.id]
    assert_task_hidden(former.client, finished, finished_log, (student_file, advisor_file, retired))

    independent = create_task(advisor, owner, "R08 负责人未共享的独立任务")
    own = independent["task"]
    transition(owner.client, own, "in_progress")
    own_log = add_log(owner.client, own, document("R08 仅负责人可读的历史记录"))
    own_file = upload(owner.client, own, "student_material", "r08-owner-after-removal")
    before = task_details(advisor, own)["task"]
    bound = advisor.request("POST", task_path(own) + "/topic", {
        "version": before["version"], "topicId": topic["id"],
    })
    assert bound["task"]["topicId"] == topic["id"] and bound["task"]["status"] == before["status"]
    assert_download(owner.client, own_file)
    assert_task_hidden(former.client, own, own_log, (own_file,))

    preserved = task_details(advisor, finished)
    assert preserved["task"]["assignee"]["id"] == former.id
    advisor.request("POST", task_path(finished) + "/topic", {
        "version": preserved["task"]["version"], "topicId": None,
    }, status=409, code="TASK_TOPIC_SCOPE_CONFIRMATION_REQUIRED")
    assert task_details(advisor, finished) == preserved
    assert_task_hidden(former.client, finished, finished_log, (student_file, advisor_file, retired))
    print("R08 HTTP: 移出最后一人后，负责人可补选归属，禁止解除旧署名任务而恢复权限", flush=True)


def set_account_enabled(admin, member, enabled):
    account = admin.request("GET", f"people/{member.id}")["account"]
    admin.request("PUT", f"admin/accounts/{member.account_id}/status", {
        "enabled": enabled, "version": account["version"],
    })


def check_member_account_access(origin, accounts, topic):
    advisor, student, disabled = accounts.advisor.client, accounts.third, accounts.fourth
    owner, candidate = accounts.student, accounts.browser_reader
    owner_ref = {"id": owner.id, "name": owner.person["name"]}
    inactive_ref = {"id": disabled.id, "name": disabled.person["name"]}
    disabled_task = create_task(advisor, disabled, "R08 停用执行人保留的协作任务", topic)["task"]
    transition(disabled.client, disabled_task, "in_progress")
    disabled_log = add_log(disabled.client, disabled_task, document("R08 停用前已保存的进度"))
    disabled_file = upload(disabled.client, disabled_task, "student_material", "r08-disabled-assignee")
    assert_download(disabled.client, disabled_file)
    task = create_task(advisor, student, "R08 离组后留待导师交接", topic)["task"]
    transition(student.client, task, "in_progress")
    log = add_log(student.client, task, document("R08 离组前的任务材料"))
    file = upload(student.client, task, "student_material", "r08-departure")
    before = task_details(advisor, task)
    assert_download(student.client, file)
    assert_download(disabled.client, file)
    person = advisor.request("GET", f"people/{student.id}")
    advisor.request("POST", f"people/{student.id}/departure", {
        "version": person["version"], "kind": "graduated",
    }, status=204)
    assert student.client.request("GET", "session")["access"] == "departed_read_only"
    assert_task_hidden(student.client, task, log, (file,), **FORBIDDEN)
    student.client.request("GET", "notifications", **FORBIDDEN)
    assert task_details(advisor, task)["task"]["assignee"]["id"] == before["task"]["assignee"]["id"]
    todo = advisor.request("GET", "todos")
    assert task["id"] in json.dumps(todo), todo

    active_preview = preview(advisor, topic, "add", candidate)
    assert active_preview["inactiveMembers"] == [] and disabled.id in active_preview["memberIds"]
    set_account_enabled(accounts.admin, disabled, False)
    assert_task_hidden(disabled.client, task, log, status=401, code="UNAUTHENTICATED")
    raw_request(disabled.client, "GET", file.url, 401, code="UNAUTHENTICATED")
    assert_task_hidden(disabled.client, disabled_task, disabled_log, status=401, code="UNAUTHENTICATED")
    raw_request(disabled.client, "GET", disabled_file.url, 401, code="UNAUTHENTICATED")
    confirm(advisor, topic, "add", candidate, active_preview, **STALE)
    assert advisor.request("GET", members_path(topic)) == [owner_ref]
    assert advisor.request("GET", members_path(topic) + "/management") == {
        "members": [owner_ref], "inactiveMembers": [inactive_ref], "collaborative": True,
    }

    rejection = {}
    for condition, student_id in (("已毕业", student.id), ("不存在", str(uuid4())), ("已停用", disabled.id)):
        error = advisor.request("POST", "tasks", {
            "title": "R08 不得给失去资格的学生交办课题任务", "topicId": topic["id"], "assigneeId": student_id,
        }, status=(403, 422))
        rejection[condition] = (advisor.status, error["code"])
    assert rejection == dict.fromkeys(rejection, (422, "ASSIGNEE_INELIGIBLE")), rejection

    suspended_preview = preview(advisor, topic, "add", candidate)
    assert suspended_preview["inactiveMembers"] == [inactive_ref]
    assert disabled.id not in suspended_preview["memberIds"]
    identity = JOURNALS["identity"]
    set_account_enabled(accounts.admin, disabled, True)
    confirm(advisor, topic, "add", candidate, suspended_preview, **STALE)
    disabled.client.request("GET", "session", status=401, code="UNAUTHENTICATED")
    restored = identity["Client"](origin)
    identity["login"](restored, *accounts.fourth_login, disabled.id, "full")
    assert disabled.id in ids(restored.request("GET", members_path(topic)))
    assert "pending_review" in task_details(restored, disabled_task)["task"]["permissions"]["transitions"]
    assert_download(restored, disabled_file)

    set_account_enabled(accounts.admin, disabled, False)
    raw_request(restored, "GET", disabled_file.url, 401, code="UNAUTHENTICATED")
    scope = preview(advisor, topic, "remove", disabled)
    assert scope["handoffTaskIds"] == [disabled_task["id"]] and scope["inactiveMembers"] == []
    remaining = confirm(advisor, topic, "remove", disabled, scope, handoffs=((disabled_task, owner.id),))
    assert remaining == [owner_ref]
    moved = task_details(owner.client, disabled_task)
    assert moved["task"]["assignee"]["id"] == owner.id and moved["task"]["status"] == "in_progress"
    assert moved["task"]["topicId"] == topic["id"]
    assert_download(owner.client, disabled_file)

    set_account_enabled(accounts.admin, disabled, True)
    removed = identity["Client"](origin)
    identity["login"](removed, *accounts.fourth_login, disabled.id, "full")
    removed.request("GET", members_path(topic), **MISSING)
    assert_task_hidden(removed, disabled_task, disabled_log, (disabled_file,))
    assert_task_hidden(removed, task, log, (file,))
    assert advisor.request("GET", members_path(topic) + "/management") == {
        "members": [owner_ref], "inactiveMembers": [], "collaborative": True,
    }
    print("R08 HTTP: 毕业与停用即时撤权，恢复账号遵守现有关系，显式移出后保留转派且不恢复读权", flush=True)


def prepare_browser(accounts):
    advisor, owner, reader = accounts.advisor.client, accounts.student, accounts.browser_reader
    topic = create_topic(advisor, owner, "R08 浏览器协作课题")
    task, log, _, student_file, advisor_file, _ = completed_materials(
        advisor, owner, topic, "R08 浏览器已验收任务", "r08-browser", retain_retired=False,
    )
    ongoing = create_task(advisor, owner, "R08 浏览器待转派任务", topic)["task"]
    _, journal_day, _, _ = seed_private_sources(accounts, owner, ongoing)
    former = accounts.fourth
    change_members(advisor, topic, "add", former)
    set_account_enabled(accounts.admin, former, False)
    return {
        "topic": {"id": topic["id"], "title": topic["title"]},
        "task": {"id": task["id"], "title": task["title"], "version": task["version"]},
        "ongoing": {"id": ongoing["id"], "title": ongoing["title"], "version": ongoing["version"]},
        "reader": {"id": reader.id, "name": reader.person["name"]},
        "owner": {"id": owner.id, "name": owner.person["name"]},
        "inactive": {"id": former.id, "name": former.person["name"]},
        "journalDay": str(journal_day),
        "logId": log["id"],
        "versions": [FIRST_LOG, SECOND_LOG],
        "files": [{"url": file.url, "filename": file.filename, "sha256": sha256(file.payload).hexdigest()}
                  for file in (student_file, advisor_file)],
    }


def test_r08(_db, origin, accounts):
    advisor = accounts.advisor.client
    topic = create_topic(advisor, accounts.student, "R08 历史科研材料")
    completed = completed_materials(
        advisor, accounts.student, topic, "R08 入组前已结的研究任务", "r08-initial",
    )
    files = check_initial_read(origin, accounts, topic, completed)
    compare_member_scopes(origin, accounts, topic)
    check_attribution_and_independent(accounts, topic)
    check_transfer_and_removal(accounts, topic, completed, files)
    check_last_collaborator_removal(accounts)
    check_member_account_access(origin, accounts, topic)
    return prepare_browser(accounts)
