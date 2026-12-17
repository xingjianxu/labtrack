"""Exercise confirmation of existing task transfers through leased HTTP."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import re
import runpy
from threading import Barrier
from uuid import uuid4


MEMBERSHIP = runpy.run_path(str(Path(__file__).with_name("r08.py")))
GUIDANCE = runpy.run_path(str(Path(__file__).with_name("r09.py")))
seed = MEMBERSHIP["seed"]
add_log = MEMBERSHIP["add_log"]
assert_download = MEMBERSHIP["assert_download"]
change_members = MEMBERSHIP["change_members"]
create_task = MEMBERSHIP["create_task"]
create_topic = MEMBERSHIP["create_topic"]
document = MEMBERSHIP["document"]
log_path = MEMBERSHIP["log_path"]
raw_request = MEMBERSHIP["raw_request"]
set_account_enabled = MEMBERSHIP["set_account_enabled"]
task_details = MEMBERSHIP["task_details"]
task_path = MEMBERSHIP["task_path"]
transition = MEMBERSHIP["transition"]
upload = MEMBERSHIP["upload"]

EXPECTED_MIGRATION = 37
REQUESTS = "task-topic-requests"
FORBIDDEN = MEMBERSHIP["FORBIDDEN"]
MISSING = MEMBERSHIP["MISSING"]
STALE = MEMBERSHIP["STALE"]
PROCESSED = {"status": 409, "code": "TASK_TOPIC_REQUEST_PROCESSED"}
SCOPE_REQUIRED = {"status": 409, "code": "TASK_TOPIC_SCOPE_CONFIRMATION_REQUIRED"}
INVALID = {"status": 422, "code": "INVALID_FIELDS"}
FIRST_LOG = "R10 前任留下的首版实验进度"
SECOND_LOG = "R10 前任修订的第二版实验进度"
THIRD_LOG = "R10 新增的第三版实验进度"
FIRST_DISCUSSION = "R10 归属变更之前的讨论"
LATER_DISCUSSION = "R10 查看共享范围后新增的讨论"
PRIVATE_JOURNAL = "R10 仅本人可查的实验日志原始数据"
PRIVATE_GUIDANCE = "R10 仅当事人及导师可查的指导问题"


def topic_with_members(advisor, owner, title, *members):
    topic = create_topic(advisor, owner, title)
    for member in members:
        change_members(advisor, topic, "add", member)
    return topic


def create_request(actor, tasks, topic, **expected):
    result = actor.request("POST", REQUESTS, {"taskIds": [task["id"] for task in tasks], "topicId": topic["id"]},
                           **(expected or {"status": 201}))
    if not expected:
        assert result["id"] and result["state"] == "pending"
    return f"{REQUESTS}/{result['id']}" if not expected else result


def preview(actor, path, **expected):
    return actor.request("POST", path + "/preview", **expected)


def decide(actor, path, decision, scope=None, **expected):
    data = {"decision": decision}
    if scope is not None:
        data["scopeVersion"] = scope["scopeVersion"]
    return actor.request("POST", path + "/decision", data, **expected)


def assert_decided(result, path, state):
    assert result == {"id": path.rsplit("/", 1)[1], "state": state}


def change_topic(actor, task, topic_id, **expected):
    return actor.request("POST", task_path(task) + "/topic", {
        "version": task_details(actor, task)["task"]["version"], "topicId": topic_id,
    }, **expected)


def post_discussion(actor, task, body):
    actor.request("POST", task_path(task) + "/discussion", {"kind": "comment", "body": body}, status=201)


def reassign(advisor, task, member):
    return advisor.request("POST", task_path(task) + "/reassign", {
        "version": task_details(advisor, task)["task"]["version"], "assigneeId": member.id,
    })["task"]


def task_materials(advisor, author, title, label, *, source=None):
    task = create_task(advisor, author, title, source)["task"]
    transition(author.client, task, "in_progress")
    retired = upload(author.client, task, "student_material", f"{label}-historic-student")
    first = document(FIRST_LOG) + [{"type": "file", "props": {"url": retired.url}}]
    log = add_log(author.client, task, first)
    revised = author.client.request("PATCH", log_path(task, log), {"version": 1, "blocks": document(SECOND_LOG)})
    assert revised["version"] == 2
    student_file = upload(author.client, task, "student_material", f"{label}-student", replaces=retired)
    advisor_file = upload(advisor, task, "advisor_reference", f"{label}-advisor")
    post_discussion(author.client, task, FIRST_DISCUSSION)
    return task_details(author.client, task)["task"], log, first, retired, student_file, advisor_file


def assert_hidden(actor, task, log=None, files=()):
    MEMBERSHIP["assert_task_hidden"](actor, task, log, files)
    hidden = actor.request("GET", task_path(task) + "/discussion", **MISSING)
    assert task["title"] not in json.dumps(hidden, ensure_ascii=False)


def assert_versions(actor, task, log, author, first, *revisions):
    history = actor.request("GET", log_path(task, log) + "/versions")
    assert [version["version"] for version in history] == list(range(1, len(revisions) + 2))
    assert [version["blocks"] for version in history] == [first, *(document(body) for body in revisions)]
    assert all(version["author"]["id"] == author.id for version in history)


def assert_batch_untouched(advisor, tasks, original, target):
    assert [task_details(advisor, task) for task in tasks] == original
    target_tasks = advisor.request("GET", f"tasks?topicId={target['id']}")
    assert {task["id"] for task in tasks}.isdisjoint(row["id"] for row in target_tasks)


def prepare_previous(_db, _origin, accounts):
    advisor, author, reader = accounts.advisor.client, accounts.student, accounts.other.client
    target = topic_with_members(advisor, author, "R10 升级前原有协作课题", accounts.other)
    task, log, first, *files = task_materials(advisor, author, "R10 升级前原有任务", "r10-previous")
    transition(author.client, task, "pending_review")
    task = transition(advisor, task, "completed")["task"]
    path = task_path(task)
    endpoints = [path, path + "/materials", path + "/discussion", log_path(task, log) + "/versions"]
    original = {endpoint: author.client.request("GET", endpoint) for endpoint in endpoints}
    assert_hidden(reader, task, log, files)

    def verify():
        for endpoint, old in original.items():
            assert author.client.request("GET", endpoint) == old, f"upgrade changed {endpoint}"
        assert_versions(author.client, task, log, author, first, SECOND_LOG)
        for file in files:
            assert_download(author.client, file)
        assert_hidden(reader, task, log, files)
        request = create_request(advisor, [task], target)
        scope = preview(advisor, request)
        assert (scope["logVersionCount"], scope["attachmentCount"], scope["discussionCount"]) == (2, 3, 1)
        assert_decided(decide(advisor, request, "approve", scope), request, "approved")
        transferred = task_details(reader, task)
        assert transferred["task"]["status"] == "completed"
        assert transferred["task"]["completedAt"] == task["completedAt"]
        assert transferred["submissions"] == original[path]["submissions"]
        assert_versions(reader, task, log, author, first, SECOND_LOG)
        assert reader.request("GET", path + "/discussion")["items"] == original[path + "/discussion"]["items"]
        for file in files:
            assert_download(reader, file)
        print("R10 HTTP: 0036 升级保留旧日志、版本、讨论和文件，批准后才对旧课题成员开放", flush=True)

    return verify


def check_application_permissions(accounts, task, target, reader):
    advisor, student, outsider = accounts.advisor.client, accounts.student.client, accounts.fourth.client
    path = task_path(task)
    other_task = create_task(advisor, accounts.fourth, "R10 无接收资格的执行人")["task"]
    create_request(outsider, [task], target, **MISSING)
    create_request(advisor, [task, other_task], target, status=422, code="TASK_TOPIC_MEMBER_REQUIRED")
    create_request(student, [task, task], target, **INVALID)
    create_request(student, [task, {"id": str(uuid4())}], target, **MISSING)
    assert advisor.request("GET", REQUESTS) == []

    patch = {"version": task["version"], "title": "普通更新不能夹带课题归属", "topicId": target["id"]}
    for actor in (advisor, student):
        actor.request("PATCH", path, patch, **INVALID)
    change_topic(advisor, task, target["id"], **SCOPE_REQUIRED)
    change_topic(student, task, target["id"], **FORBIDDEN)
    advisor.request("POST", "tasks/confirmations", {"items": [{
        "taskId": task["id"], "version": task["version"], "decision": "confirm", "topicId": target["id"],
    }]}, **INVALID)

    request = create_request(student, [task], target)
    listing = student.request("GET", REQUESTS)
    assert listing == advisor.request("GET", REQUESTS) and reader.request("GET", REQUESTS) == []
    [item] = listing
    assert item == {
        "id": request.rsplit("/", 1)[1], "state": "pending", "taskIds": [task["id"]],
        "tasks": [{"id": task["id"], "title": task["title"]}], "topicId": target["id"],
        "topicTitle": target["title"], "requestedBy": {"id": accounts.student.id, "name": accounts.student.person["name"]},
        "createdAt": item["createdAt"],
    }
    assert item["createdAt"]
    preview(student, request, **FORBIDDEN)
    preview(reader, request, **FORBIDDEN)
    scope = preview(advisor, request)
    decide(student, request, "approve", scope, **FORBIDDEN)
    decide(student, request, "reject", **FORBIDDEN)
    decide(reader, request, "cancel", **MISSING)
    decide(accounts.peer.client, request, "approve", scope, **STALE)
    decide(advisor, request, "approve", **INVALID)
    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": accounts.student.account_id})
    try:
        preview(accounts.admin, request, **FORBIDDEN)
        decide(accounts.admin, request, "approve", scope, **FORBIDDEN)
    finally:
        accounts.admin.request("DELETE", "session/impersonation")
    assert_hidden(reader, task)
    assert task_details(advisor, task)["task"]["topicId"] is None
    assert_decided(decide(student, request, "cancel"), request, "cancelled")
    decide(advisor, request, "approve", scope, **PROCESSED)

    request = create_request(student, [task], target)
    assert_decided(decide(advisor, request, "reject"), request, "rejected")
    request = create_request(student, [task], target)
    assert_decided(decide(advisor, request, "cancel"), request, "cancelled")
    assert advisor.request("GET", REQUESTS) == []
    assert student.request("GET", REQUESTS) == []
    assert_hidden(reader, task)
    print("R10 HTTP: 普通更新和普通批量决定不能夹带扩权，学生自批、他人申请及越权读取被拒绝，拒绝与取消保持私密", flush=True)


def check_batch(accounts, task, log, first, files, target, batch_task):
    advisor, student = accounts.advisor.client, accounts.student.client
    former, removed, stable, disabled = accounts.other, accounts.browser_reader, accounts.third, accounts.fourth
    tasks = [task, batch_task]
    retired, student_file, advisor_file = files
    for reader in (former, removed, stable):
        assert_hidden(reader.client, task, log, files)
        assert_hidden(reader.client, batch_task)
    request = create_request(student, tasks, target)
    old = preview(advisor, request)
    expected_tasks = sorted([{field: t[field] for field in ("id", "title", "version")} for t in tasks],
                            key=lambda item: item["id"])
    members = sorted([{"id": member.id, "name": member.person["name"]} for member in
                      (accounts.student, removed, stable, disabled)], key=lambda item: item["id"])
    assert re.fullmatch(r"[0-9a-f]{64}", old["scopeVersion"])
    assert old == {"scopeVersion": old["scopeVersion"], "members": members, "memberIds": [m["id"] for m in members],
                   "inactiveMembers": [], "taskIds": [t["id"] for t in expected_tasks], "tasks": expected_tasks,
                   "handoffTaskIds": [], "logCount": 1, "logVersionCount": 2, "attachmentCount": 3,
                   "discussionCount": 1, "topicTitle": target["title"]}
    assert_hidden(stable.client, task, log, files)

    def stale_and_refresh(scope):
        before = [task_details(advisor, entry) for entry in tasks]
        decide(advisor, request, "approve", scope, **STALE)
        assert_batch_untouched(advisor, tasks, before, target)
        for entry in tasks:
            assert_hidden(stable.client, entry, log if entry == task else None)
        refreshed = preview(advisor, request)
        assert refreshed["scopeVersion"] != scope["scopeVersion"]
        return refreshed

    change_members(advisor, target, "remove", removed)
    change_members(advisor, target, "add", former)
    second = stale_and_refresh(old)
    assert set(second["memberIds"]) == (set(old["memberIds"]) - {removed.id}) | {former.id}
    assert second["tasks"] == old["tasks"]
    replaced = upload(advisor, task, "advisor_reference", "r10-replaced-advisor", replaces=advisor_file)
    assert replaced.id != advisor_file.id
    third = stale_and_refresh(second)
    assert third["attachmentCount"] == second["attachmentCount"] and third["memberIds"] == second["memberIds"]
    post_discussion(student, task, LATER_DISCUSSION)
    fourth = stale_and_refresh(third)
    assert fourth["discussionCount"] == third["discussionCount"] + 1
    assert fourth["tasks"] == third["tasks"], "adding only a discussion should not change task revisions"
    later_log = add_log(student, batch_task, document("R10 批量第二项新增日志"))
    fifth = stale_and_refresh(fourth)
    assert fifth["logCount"] == fourth["logCount"] + 1 and fifth["logVersionCount"] == fourth["logVersionCount"] + 1
    new_log = student.request("PATCH", log_path(batch_task, later_log), {"version": 1, "blocks": document(THIRD_LOG)})
    assert new_log["version"] == 2
    sixth = stale_and_refresh(fifth)
    assert sixth["logCount"] == fifth["logCount"] and sixth["logVersionCount"] == fifth["logVersionCount"] + 1
    set_account_enabled(accounts.admin, disabled, False)
    seventh = stale_and_refresh(sixth)
    assert seventh["inactiveMembers"] == [{"id": disabled.id, "name": disabled.person["name"]}]
    assert set(seventh["memberIds"]) == set(sixth["memberIds"]) - {disabled.id}

    topic_path = f"topics/{target['id']}"
    updated_name = "R10 改名后的协作课题"
    changed_topic = advisor.request("PATCH", topic_path, {
        "version": advisor.request("GET", topic_path)["version"], "title": updated_name,
    })
    assert changed_topic["title"] == updated_name
    current = stale_and_refresh(seventh)
    assert current["topicTitle"] == updated_name and seventh["topicTitle"] == target["title"]
    assert current["tasks"] == seventh["tasks"] and current["members"] == seventh["members"]
    assert_hidden(former.client, task, log, (retired, student_file, replaced))
    assert_hidden(stable.client, task, log, (retired, student_file, replaced))

    before = [task_details(advisor, entry) for entry in tasks]
    assert_decided(decide(advisor, request, "approve", current), request, "approved")
    for entry, prior in zip(tasks, before):
        detail = task_details(advisor, entry)
        assert detail["task"]["topicId"] == target["id"]
        assert detail["task"]["version"] == prior["task"]["version"] + 1
        for field in ("assignee", "title", "status", "confirmation", "dueDate"):
            assert detail["task"][field] == prior["task"][field]
        [period] = detail["topicPeriods"]
        assert period["topicId"] == target["id"] and period["endedAt"] is None
        assert period["startedBy"]["id"] == accounts.advisor.id
        assert detail["timeline"][:-1] == prior["timeline"]
        assert detail["timeline"][-1]["kind"] == "topic_changed"
        assert detail["timeline"][-1]["topicId"] == target["id"]
    assert {item["id"] for item in stable.client.request("GET", f"tasks?topicId={target['id']}")} == {t["id"] for t in tasks}
    assert all(row["assignee"]["id"] != stable.id for row in stable.client.request("GET", "tasks"))
    for reader in (stable.client, former.client):
        assert_versions(reader, task, log, former, first, SECOND_LOG)
        assert reader.request("GET", task_path(task) + "/discussion")["items"] == advisor.request(
            "GET", task_path(task) + "/discussion")["items"]
        for file in (retired, student_file, replaced):
            assert_download(reader, file)
        raw_request(reader, "GET", advisor_file.url, 404, code="NOT_FOUND")
    create_request(stable.client, [task], target, **FORBIDDEN)
    MEMBERSHIP["assert_read_only"](advisor, stable.client, task, log, student_file, replaced)
    assert_hidden(removed.client, task, log, (retired, student_file, replaced))
    raw_request(disabled.client, "GET", retired.url, 401, code="UNAUTHENTICATED")
    set_account_enabled(accounts.admin, disabled, True)
    identity = MEMBERSHIP["JOURNALS"]["identity"]
    restored = identity["Client"](disabled.client.origin)
    identity["login"](restored, *accounts.fourth_login, disabled.id, "full")
    assert_versions(restored, task, log, former, first, SECOND_LOG)
    assert_download(restored, replaced)
    print("R10 HTTP: 等量成员和附件替换、讨论与日志版本新增、接收资格和课题名称变化均使旧版本整批失效，重看后两项一起转入", flush=True)
    return retired, student_file, replaced


def check_eligibility(accounts, target):
    advisor, student, replacement = accounts.advisor.client, accounts.student.client, accounts.third
    task = create_task(advisor, accounts.student, "R10 预览后转派的任务")["task"]
    request = create_request(student, [task], target)
    scope = preview(advisor, request)
    reassign(advisor, task, replacement)
    decide(advisor, request, "approve", scope, **STALE)
    assert task_details(advisor, task)["task"]["topicId"] is None
    assert student.request("GET", REQUESTS) == []
    assert replacement.client.request("GET", REQUESTS) == []
    assert_decided(decide(advisor, request, "cancel"), request, "cancelled")

    request = create_request(advisor, [task], target)
    scope = preview(advisor, request)
    topic_path = f"topics/{target['id']}"
    version = advisor.request("GET", topic_path)["version"]
    paused = advisor.request("POST", topic_path + "/decision", {"version": version, "action": "pause"})
    decide(advisor, request, "approve", scope, **STALE)
    assert task_details(advisor, task)["task"]["topicId"] is None
    advisor.request("POST", topic_path + "/decision", {"version": paused["version"], "action": "resume"})
    assert_decided(decide(advisor, request, "cancel"), request, "cancelled")
    print("R10 HTTP: 学生申请后转派与目标暂停均阻止旧确认，转派后申请从学生列表裁剪", flush=True)


def check_inactive_only(accounts):
    advisor, owner, inactive = accounts.advisor.client, accounts.student, accounts.fourth
    target = topic_with_members(advisor, owner, "R10 仅有暂时禁用协作者的课题", inactive)
    task = create_task(advisor, owner, "R10 暂停账号也须预览潜在共享范围")["task"]
    set_account_enabled(accounts.admin, inactive, False)
    try:
        change_topic(advisor, task, target["id"], **SCOPE_REQUIRED)
        path = create_request(advisor, [task], target)
        scope = preview(advisor, path)
        assert scope["memberIds"] == [owner.id]
        assert scope["inactiveMembers"] == [{"id": inactive.id, "name": inactive.person["name"]}]
        assert task_details(advisor, task)["task"]["topicId"] is None
        assert_decided(decide(advisor, path, "approve", scope), path, "approved")
    finally:
        set_account_enabled(accounts.admin, inactive, True)
    print("R10 HTTP: 唯一协作者账号暂禁用时，普通入口仍要求预览，待恢复者列入范围", flush=True)


def check_competing_batches(accounts):
    advisor, peer = accounts.advisor.client, accounts.peer.client
    target = topic_with_members(advisor, accounts.student, "R10 并发批量的共同目标", accounts.other)
    first, second, independent = (
        create_task(advisor, accounts.student, f"R10 并发批量任务 {number}")["task"] for number in range(1, 4)
    )
    requests = ((advisor, create_request(advisor, [first, second], target), second),
                (peer, create_request(peer, [independent, first], target), independent))
    decisions = [(actor, path, preview(actor, path), exclusive) for actor, path, exclusive in requests]
    begin = Barrier(2, timeout=5)

    def approve(entry):
        actor, path, scope, exclusive = entry
        begin.wait()
        response = decide(actor, path, "approve", scope, status=(200, 409))
        return actor.status, (response, path, exclusive)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = dict(pool.map(approve, decisions))
    assert set(results) == {200, 409}, results
    winner, winning_path, transferred = results[200]
    loser, losing_path, untouched = results[409]
    assert_decided(winner, winning_path, "approved")
    assert loser["code"] == "STALE_VERSION"
    for task in (first, transferred):
        detail = task_details(advisor, task)
        assert detail["task"]["topicId"] == target["id"]
        assert len(detail["topicPeriods"]) == 1
    assert task_details(advisor, untouched)["task"] == untouched
    assert_hidden(accounts.other.client, untouched)
    assert_decided(decide(advisor, losing_path, "cancel"), losing_path, "cancelled")
    print("R10 HTTP: 两项重叠批量并发确认只成功一组，冲突组的独有任务仍保持原归属和读权", flush=True)


def check_concurrent_and_transfer(accounts, task, log, files, target):
    advisor = accounts.advisor.client
    old_reader, new_reader = accounts.third.client, accounts.browser_reader.client
    destination = topic_with_members(advisor, accounts.student, "R10 跨课题接收方", accounts.browser_reader)
    change_topic(advisor, task, destination["id"], **SCOPE_REQUIRED)
    assert_hidden(new_reader, task, log, files)
    path = create_request(advisor, [task], destination)
    scope = preview(advisor, path)
    parallel = type(advisor)(advisor.origin)
    for cookie in advisor.cookies:
        parallel.cookies.set_cookie(cookie)
    begin = Barrier(2, timeout=5)

    def approve(actor):
        begin.wait()
        result = decide(actor, path, "approve", scope, status=(200, 409))
        return actor.status, result

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = dict(pool.map(approve, (advisor, parallel)))
    assert set(outcomes) == {200, 409}, outcomes
    assert_decided(outcomes[200], path, "approved")
    assert outcomes[409]["code"] == "TASK_TOPIC_REQUEST_PROCESSED"
    detail = task_details(advisor, task)
    assert detail["task"]["topicId"] == destination["id"]
    old, current = detail["topicPeriods"]
    assert old["topicId"] == target["id"] and current["topicId"] == destination["id"]
    assert old["endedAt"] == current["startedAt"] and current["endedAt"] is None
    assert old["endedBy"] == current["startedBy"]
    events = [event for event in detail["timeline"] if event["kind"] == "topic_changed"]
    assert [event["topicId"] for event in events] == [target["id"], destination["id"]]
    assert target["id"] not in json.dumps(task_details(new_reader, task), ensure_ascii=False)
    assert_hidden(old_reader, task, log, files)
    assert task["id"] not in {row["id"] for row in old_reader.request("GET", f"tasks?topicId={target['id']}")}
    assert task_details(new_reader, task)["task"]["topicId"] == destination["id"]
    for file in files:
        assert_download(new_reader, file)

    detached = change_topic(advisor, task, None)
    assert detached["task"]["topicId"] is None and all(period["endedAt"] for period in detached["topicPeriods"])
    assert_hidden(new_reader, task, log, files)
    assert_hidden(old_reader, task, log, files)
    for file in files:
        assert_download(accounts.student.client, file)
    print("R10 HTTP: 并发双批准只落一次归属；跨课题转出和解除后，原课题详情、讨论、历史版本和附件旧地址立即失权", flush=True)


def check_private(accounts, task):
    student, advisor = accounts.student.client, accounts.advisor.client
    day = GUIDANCE["today_for"](accounts.student)
    journal = GUIDANCE["write_journal"](accounts, day, task, PRIVATE_JOURNAL)
    weekly, _ = GUIDANCE["create_weekly_item"](accounts.student, day, task)
    guidance = GUIDANCE["request_help"](student, PRIVATE_GUIDANCE, taskId=task["id"])
    assert PRIVATE_JOURNAL in json.dumps(student.request("GET", journal), ensure_ascii=False)
    assert PRIVATE_GUIDANCE in json.dumps(GUIDANCE["guidance"](advisor, id=guidance["id"]), ensure_ascii=False)
    return journal, weekly, guidance["id"]


def assert_private(reader, task, journal, weekly, guidance_id):
    assert reader.request("GET", task_path(task) + "/journal-links") == []
    assert GUIDANCE["guidance"](reader, taskId=task["id"]) == []
    source_paths = (journal, journal + "/tasks", weekly, f"guidance?id={guidance_id}")
    shared_paths = (task_path(task), task_path(task) + "/materials", task_path(task) + "/discussion", "notifications")
    responses = [reader.request("GET", path, **MISSING) for path in source_paths]
    responses += [reader.request("GET", path) for path in shared_paths]
    for response in responses:
        GUIDANCE["expect_clipped"](response, PRIVATE_JOURNAL, PRIVATE_GUIDANCE, GUIDANCE["WEEKLY_GOAL"], guidance_id)


def check_decision_notices(accounts):
    advisor, applicant = accounts.advisor.client, accounts.student.client
    peer, target_member, outsider = accounts.peer.client, accounts.other.client, accounts.third.client
    people = (advisor, peer, applicant, target_member, outsider)
    target = topic_with_members(advisor, accounts.student, "R10 通知不应包含的目标课题标题", accounts.other)
    outcomes = {"approve": "approved", "reject": "rejected", "cancel": "cancelled"}
    expected_messages = {
        "approve": "任务转入协作课题的申请已批准",
        "reject": "任务转入协作课题的申请已拒绝",
        "cancel": "任务转入协作课题的申请已由导师取消",
    }
    observed = {}

    def new_notices(actor, previous):
        return GUIDANCE["new_notices"](actor, previous[actor])

    for action, state in outcomes.items():
        task, log, _, *files = task_materials(advisor, accounts.student, f"R10 不公开的通知任务 {action}",
                                               f"r10-decision-{action}")
        previous = {actor: GUIDANCE["notice_ids"](actor) for actor in people}
        path = create_request(applicant, [task], target)
        request_id = path.rsplit("/", 1)[1]
        for recipient in (advisor, peer):
            [pending] = new_notices(recipient, previous)
            assert pending["message"] == "有任务转入协作课题的申请待处理"
        for nonrecipient in (applicant, target_member, outsider):
            assert new_notices(nonrecipient, previous) == []

        previous = {actor: GUIDANCE["notice_ids"](actor) for actor in people}
        scope = preview(advisor, path) if action == "approve" else None
        assert_decided(decide(advisor, path, action, scope), path, state)
        [outcome] = [item for item in new_notices(applicant, previous) if item["message"].startswith("任务转入协作课题的申请")]
        observed[action] = outcome["message"]
        assert outcome["source"] is None
        for nonrecipient in (advisor, peer, target_member, outsider):
            assert all(not item["message"].startswith("任务转入协作课题的申请")
                       for item in new_notices(nonrecipient, previous))

        if action == "approve":
            change_topic(advisor, task, None)
        reassign(advisor, task, accounts.other)
        assert_hidden(applicant, task, log, files)
        [retained] = [item for item in applicant.request("GET", "notifications")["items"] if item["id"] == outcome["id"]]
        assert retained == outcome and retained["source"] is None
        GUIDANCE["expect_clipped"](retained, task["id"], task["title"], target["title"], request_id, FIRST_LOG,
                                   *(file.filename for file in files))

    assert observed == expected_messages, f"结果通知实际文案 {observed}"
    task = create_task(advisor, accounts.student, "R10 申请人自行取消通知")["task"]
    path = create_request(applicant, [task], target)
    previous = {applicant: GUIDANCE["notice_ids"](applicant)}
    assert_decided(decide(applicant, path, "cancel"), path, "cancelled")
    assert new_notices(applicant, previous) == []
    print("R10 HTTP: 导师收到待处理通知，申请人收到可辨别的三种处理结果，失权后保留提示且不带来源和材料", flush=True)


def prepare_browser(accounts):
    advisor, owner = accounts.advisor.client, accounts.student
    old_reader, new_reader = accounts.other, accounts.browser_reader
    source = topic_with_members(advisor, owner, "R10 浏览器原课题", old_reader)
    target = topic_with_members(advisor, owner, "R10 浏览器目标课题", new_reader)
    personal = topic_with_members(advisor, owner, "R10 浏览器协作者已全部退出的课题", new_reader)
    change_members(advisor, personal, "remove", new_reader)
    paused = topic_with_members(advisor, owner, "R10 浏览器已暂停的协作课题", new_reader)
    paused_path = f"topics/{paused['id']}"
    paused = advisor.request("POST", paused_path + "/decision", {
        "version": advisor.request("GET", paused_path)["version"], "action": "pause",
    })
    inactive = topic_with_members(advisor, owner, "R10 浏览器仅有禁用协作者的课题", accounts.fourth)
    set_account_enabled(accounts.admin, accounts.fourth, False)
    owner_topics = {topic["id"]: topic for topic in owner.client.request("GET", "topics")}
    assert owner_topics[target["id"]]["hasCollaborators"] is True
    assert owner_topics[inactive["id"]]["hasCollaborators"] is True
    assert owner_topics[personal["id"]]["hasCollaborators"] is False
    assert owner_topics[paused["id"]]["hasCollaborators"] is True
    assert owner_topics[personal["id"]]["state"] == "active" and owner_topics[paused["id"]]["state"] == "paused"
    task, log, _, retired, student_file, advisor_file = task_materials(
        advisor, owner, "R10 浏览器共享保留材料", "r10-browser", source=source,
    )
    companion = create_task(advisor, owner, "R10 浏览器同批转入的第二项", source)["task"]
    return {
        "task": task, "companion": companion, "source": source, "target": target,
        "personalTopicTitle": personal["title"], "pausedTopicTitle": paused["title"],
        "inactiveCollaboratorTopicTitle": inactive["title"],
        "reader": {"id": new_reader.id, "name": new_reader.person["name"]},
        "versions": [FIRST_LOG, SECOND_LOG], "logId": log["id"], "newDiscussion": LATER_DISCUSSION,
        "files": [{"url": file.url, "filename": file.filename, "sha256": sha256(file.payload).hexdigest()}
                  for file in (student_file, advisor_file)],
        "retiredUrl": retired.url,
    }


def test_r10(_db, _origin, accounts):
    advisor, student = accounts.advisor.client, accounts.student
    target = topic_with_members(advisor, student, "R10 协作课题", accounts.browser_reader, accounts.third)
    task, log, first, *files = task_materials(advisor, accounts.other, "R10 含前任日志的已有任务", "r10")
    task = reassign(advisor, task, student)
    check_application_permissions(accounts, task, target, accounts.third.client)
    change_members(advisor, target, "add", accounts.fourth)
    batch_task = create_task(advisor, student, "R10 原子更新的批量第二项")["task"]
    batch_task = transition(student.client, batch_task, "in_progress")["task"]
    journal, weekly, guidance_id = check_private(accounts, task)
    current_files = check_batch(accounts, task, log, first, files, target, batch_task)
    assert_private(accounts.third.client, task, journal, weekly, guidance_id)
    check_eligibility(accounts, target)
    check_inactive_only(accounts)
    check_competing_batches(accounts)
    check_concurrent_and_transfer(accounts, task, log, current_files, target)
    check_decision_notices(accounts)
    return prepare_browser(accounts)
