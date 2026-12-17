"""Exercise advisor task disposition through leased HTTP and browser fixtures."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import json
from pathlib import Path
import runpy
from threading import Barrier
from urllib.parse import urlencode
from uuid import UUID

from host_db import query


TRANSFER = runpy.run_path(str(Path(__file__).with_name("r10.py")))
GUIDANCE = TRANSFER["GUIDANCE"]
MEMBERSHIP = TRANSFER["MEMBERSHIP"]
seed = TRANSFER["seed"]
add_log = TRANSFER["add_log"]
assert_download = TRANSFER["assert_download"]
assert_hidden = TRANSFER["assert_hidden"]
change_members = TRANSFER["change_members"]
create_task = GUIDANCE["create_task"]
document = TRANSFER["document"]
log_path = TRANSFER["log_path"]
raw_request = TRANSFER["raw_request"]
task_details = TRANSFER["task_details"]
task_materials = TRANSFER["task_materials"]
task_path = TRANSFER["task_path"]
today_for = GUIDANCE["today_for"]
topic_with_members = TRANSFER["topic_with_members"]
transition = TRANSFER["transition"]

EXPECTED_MIGRATION = 39
FORBIDDEN = TRANSFER["FORBIDDEN"]
MISSING = TRANSFER["MISSING"]
STALE = TRANSFER["STALE"]
INVALID = TRANSFER["INVALID"]
BLOCKED = {"status": 409, "code": "TASK_DISPOSITION_UNAVAILABLE"}
TARGET_BLOCKED = {"status": 409, "code": "TASK_MERGE_TARGET_UNAVAILABLE"}
SCOPE_MISMATCH = {"status": 409, "code": "TASK_MERGE_SCOPE_MISMATCH"}
PENDING = {"status": 409, "code": "TASK_DEADLINE_REQUEST_PENDING"}
PLAN_CONFLICT = {"status": 409, "code": "TASK_PLAN_ITEMS_CONFLICT"}
MATERIALS_LOCKED = {"status": 409, "code": "TASK_MATERIALS_LOCKED"}
PAUSE_NOTE = "暂停以等待仪器检修，复查后再安排"
STOP_NOTE = "终止旧实验路线，保留已有工作记录"
PRIVATE_JOURNAL = "R12 私密实验日志的校准数据"
PRIVATE_GUIDANCE = "R12 不应复制的私人指导内容"
WEEKLY = "weekly-items"


def disposition(actor, task, action, *, version=None, note="", expected=None, **fields):
    if version is None:
        version = task_details(actor, task)["task"]["version"]
    return actor.request("POST", task_path(task) + "/disposition", {
        "version": version, "action": action, "note": note, **fields,
    }, **(expected or {}))


def deadline_request(student, task, requested, note):
    response = student.request("POST", task_path(task) + "/deadline-requests", {
        "version": task_details(student, task)["task"]["version"],
        "requestedDueDate": requested, "note": note,
    }, status=201)
    return response["pendingDeadlineRequest"]


def decide_deadline(advisor, task, request, outcome):
    return advisor.request("POST", task_path(task) + f"/deadline-requests/{request['id']}/decision", {
        "version": task_details(advisor, task)["task"]["version"], "outcome": outcome,
    })


def plans(actor, week, owner=None):
    filters = {"weekStart": week}
    if owner is not None:
        filters["studentId"] = owner.id
    return actor.request("GET", f"{WEEKLY}?{urlencode(filters)}")


def board_tasks(advisor, owner):
    return {task["taskId"]: task for task in advisor.request("GET", f"research/board/{owner.id}")["tasks"]}


def board_counts(advisor, owner):
    [row] = [row for row in advisor.request("GET", "research/board")["rows"] if row["studentId"] == owner.id]
    return row["taskCounts"]


def todo_ids(advisor):
    return {row["requestId"] for row in advisor.request("GET", "todos") if row["kind"] == "task_deadline_request"}


def race(call, *actors):
    begin = Barrier(len(actors), timeout=5)

    def attempt(actor):
        begin.wait()
        result = call(actor)
        return actor.status, result

    with ThreadPoolExecutor(max_workers=len(actors)) as pool:
        return list(pool.map(attempt, actors))


def assert_disposed(detail, before, action, state, advisor, **fields):
    task, previous = detail["task"], before["task"]
    assert task["disposition"]["state"] == state
    assert task["version"] == previous["version"] + 1
    for field in ("status", "confirmation", "dueDate", "originalDueDate", "assignee", "completedAt", "topicId"):
        assert task[field] == previous[field], f"{action} modified {field}"
    assert detail["submissions"] == before["submissions"]
    assert detail["topicPeriods"] == before["topicPeriods"]
    assert detail.get("pendingDeadlineRequest") == before.get("pendingDeadlineRequest")
    assert detail["timeline"][:-1] == before["timeline"]
    event = detail["timeline"][-1]
    assert event["kind"] == "disposition_changed" and event["actor"]["id"] == advisor.id
    assert event["beforeStatus"] == event["afterStatus"] == previous["status"]
    assert event["disposition"] == {"action": action, "state": state, **fields}
    for field, value in fields.items():
        assert task["disposition"][field] == value
    if state != "active":
        assert not task["overdue"] and not task["dueToday"] and task["completedAt"] is None
        assert task["permissions"]["transitions"] == []


def assert_write_frozen(accounts, task, log):
    student, advisor = accounts.student.client, accounts.advisor.client
    path = task_path(task)
    detail = task_details(advisor, task)
    before_materials = advisor.request("GET", path + "/materials")
    assert student.request("GET", path + "/materials")["permissions"]["writeStudentMaterials"] is False
    assert before_materials["permissions"]["addAdvisorReference"] is False
    student.request("POST", path + "/status", {
        "version": detail["task"]["version"], "status": "pending_review",
    }, status=(403, 409))
    student.request("POST", path + "/logs", {"blocks": document("不得新写进度")}, **MATERIALS_LOCKED)
    student.request("PATCH", log_path(task, log), {
        "version": 2, "blocks": document("不得改写旧材料"),
    }, **MATERIALS_LOCKED)
    for actor, purpose in ((student, "student_material"), (advisor, "advisor_reference")):
        path_files = MEMBERSHIP["owner_files"](task, purpose)
        raw_request(actor, "POST", f"{path_files}?filename=blocked.pdf", 409, MEMBERSHIP["pdf"](purpose),
                    code=MATERIALS_LOCKED["code"])
    assert advisor.request("GET", path + "/materials") == before_materials
    assert task_details(advisor, task) == detail


def assert_discussion_frozen(accounts, task, thread, selection, preview):
    student, advisor = accounts.student.client, accounts.advisor.client
    path = task_path(task) + "/discussion"
    [private] = GUIDANCE["guidance"](student, id=thread["id"])
    assert private["taskId"] == task["id"] and private["question"] == thread["question"]
    assert private["canShareExcerpt"] is False, "private guidance still offers publication for a frozen task"
    before = student.request("GET", path)
    assert before["canPost"] is False and before["items"]
    for actor in (student, advisor):
        actor.request("POST", path, {"kind": "comment", "body": "处置后不得发布"}, **MATERIALS_LOCKED)
    student.request("POST", path, selection, **MATERIALS_LOCKED)
    student.request("POST", path, {"kind": "excerpt_confirm", "previewId": preview["previewId"]}, **MATERIALS_LOCKED)
    assert student.request("GET", path) == before
    GUIDANCE["expect_clipped"](before, thread["question"], thread["id"])


def check_pause_and_stop(accounts, today, week):
    advisor, owner = accounts.advisor.client, accounts.student
    student, peer, admin = owner.client, accounts.peer.client, accounts.admin
    task, log, first, *files = task_materials(advisor, owner, "R12 暂停和终止的实验路线", "r12-pause")
    due, requested, review = (today - timedelta(days=2)).isoformat(), (today + timedelta(days=6)).isoformat(), (
        today + timedelta(days=3)).isoformat()
    advisor.request("PATCH", task_path(task), {"version": task["version"], "dueDate": due})
    pending = deadline_request(student, task, requested, "试验仪器暂不可用")
    target = create_task(advisor, owner, "R12 暂停时保留的另一任务")
    question = "R12 私密指导中的样品序列不能在暂停后发布"
    thread = GUIDANCE["request_help"](student, question, taskId=task["id"])
    assert thread["canShareExcerpt"] is True
    selection = {"kind": "excerpt_preview", "source": {"kind": "guidance", "id": thread["id"], "field": "question"},
                 "body": question}
    preview = student.request("POST", task_path(task) + "/discussion", selection)
    assert preview["body"] == question
    before = task_details(advisor, task)
    board_before = board_counts(advisor, owner)
    version = before["task"]["version"]
    assert before["task"]["overdue"] and pending["id"] in todo_ids(advisor)
    assert set(before["task"]["permissions"]["dispositionActions"]) == {"pause", "stop", "merge", "to_plan"}
    assert task_details(student, task)["task"]["permissions"]["dispositionActions"] == []
    for actor in (student, admin):
        disposition(actor, task, "pause", version=version, reviewOn=review, expected=FORBIDDEN)
    admin.request("POST", "session/impersonation", {"targetAccountId": owner.account_id})
    try:
        disposition(admin, task, "pause", version=version, reviewOn=review, expected=FORBIDDEN)
    finally:
        admin.request("DELETE", "session/impersonation")
    disposition(advisor, task, "pause", expected=INVALID)
    disposition(advisor, task, "pause", version=version - 1, reviewOn=review, expected=STALE)
    disposition(advisor, task, "stop", note=STOP_NOTE, expected=PENDING)
    disposition(advisor, task, "merge", targetTaskId=target["id"], expected=PENDING)
    disposition(advisor, task, "to_plan", weekStart=week, expected=PENDING)
    assert task_details(advisor, task) == before

    real_account = admin.request("GET", "session")["real"]["accountId"]
    admin.request("POST", "session/impersonation", {"targetAccountId": accounts.advisor.account_id})
    try:
        assert disposition(admin, task, "pause", reviewOn=review, note=PAUSE_NOTE) == {"state": "paused"}
    finally:
        admin.request("DELETE", "session/impersonation")
    paused = task_details(advisor, task)
    assert_disposed(paused, before, "pause", "paused", accounts.advisor, reviewOn=review)
    assert set(paused["task"]["permissions"]["dispositionActions"]) == {"resume", "stop", "merge", "to_plan"}
    assert paused["timeline"][-1]["note"] == PAUSE_NOTE
    audit_query = urlencode({"realAccountId": real_account, "effectiveAccountId": accounts.advisor.account_id})
    audit = admin.request("GET", f"admin/audit?{audit_query}")
    assert any(row["action"] == "task.disposition_changed" and row["targetId"] == task["id"]
               for row in audit["items"])
    assert pending["id"] in todo_ids(advisor)
    detail_path = f"research/board/{owner.id}"
    workbench = advisor.request("GET", detail_path)
    assert task["id"] not in {row["taskId"] for row in workbench["tasks"]}
    assert task["id"] not in {row["taskId"] for row in workbench["completedDeadlineChanges"]}, (
        "pause with pending deadline is incorrectly grouped under completed tasks")
    assert workbench["pausedDeadlineChanges"] == [{
        "taskId": task["id"], "title": task["title"], "dueDate": due, "status": "in_progress",
        "overdue": False, "deadlineChangePending": True,
    }]
    assert board_counts(advisor, owner) == {**board_before, "overdue": board_before["overdue"] - 1}
    assert_write_frozen(accounts, task, log)
    assert_discussion_frozen(accounts, task, thread, selection, preview)
    disposition(peer, task, "resume", version=version, expected=STALE)
    assert disposition(peer, task, "resume", note="仪器检修完毕") == {"state": "active"}
    resumed = task_details(advisor, task)
    assert_disposed(resumed, paused, "resume", "active", accounts.peer)
    assert resumed["task"]["dueDate"] == due and resumed["task"]["overdue"]
    assert resumed["task"]["disposition"].get("reviewOn") is None
    assert resumed["timeline"][-2]["disposition"]["reviewOn"] == review
    assert pending["id"] in todo_ids(advisor)
    assert "pausedDeadlineChanges" not in advisor.request("GET", detail_path)
    assert GUIDANCE["guidance"](student, id=thread["id"])[0]["canShareExcerpt"] is True
    assert student.request("GET", task_path(task) + "/discussion")["canPost"] is True
    preview_after_resume = student.request("POST", task_path(task) + "/discussion", selection)
    TRANSFER["assert_versions"](student, task, log, owner, first, TRANSFER["SECOND_LOG"])
    for file in files:
        assert_download(student, file)
    add_log(student, task, document("R12 恢复后重新保存的进度"))
    decide_deadline(advisor, task, pending, "rejected")
    assert pending["id"] not in todo_ids(advisor)
    before_stop = transition(student, task, "pending_review")
    assert before_stop["submissions"][0]["acceptedAt"] is None
    assert board_tasks(advisor, owner)[task["id"]]["overdue"]
    counts = board_counts(advisor, owner)
    disposition(advisor, task, "stop", note="  ", expected=INVALID)
    assert disposition(advisor, task, "stop", note=STOP_NOTE) == {"state": "stopped"}
    stopped = task_details(advisor, task)
    assert_disposed(stopped, before_stop, "stop", "stopped", accounts.advisor)
    assert stopped["task"]["permissions"]["dispositionActions"] == []
    assert stopped["timeline"][-1]["note"] == STOP_NOTE and stopped["task"]["completedAt"] is None
    assert task["id"] not in board_tasks(advisor, owner)
    assert board_counts(advisor, owner) == {**counts, "pendingReview": counts["pendingReview"] - 1,
                                          "overdue": counts["overdue"] - 1}
    disposition(advisor, task, "resume", expected=BLOCKED)
    advisor.request("POST", task_path(task) + "/status", {
        "version": stopped["task"]["version"], "status": "completed",
    }, status=(403, 409))
    assert task_details(advisor, task) == stopped
    assert_discussion_frozen(accounts, task, thread, selection, preview_after_resume)

    separate = deadline_request(student, target, requested, "暂停仍可处理的独立改期")
    disposition(advisor, target, "pause", reviewOn=review)
    assert advisor.request("GET", detail_path)["pausedDeadlineChanges"][0]["taskId"] == target["id"]
    assert separate["id"] in todo_ids(advisor)
    decided = decide_deadline(advisor, target, separate, "approved")
    assert decided["task"]["dueDate"] == requested and decided["task"]["disposition"] == {
        "state": "paused", "reviewOn": review,
    }
    assert "pendingDeadlineRequest" not in decided and separate["id"] not in todo_ids(advisor)
    assert "pausedDeadlineChanges" not in advisor.request("GET", detail_path)
    print("R12 HTTP: 按有效导师身份处置，暂停复查与恢复保留原期限和待审改期，终止退出验收与超期统计", flush=True)


def check_merge_and_scope(accounts, today):
    advisor, owner, reader = accounts.advisor.client, accounts.student, accounts.other
    observer, newcomer = accounts.browser_reader, accounts.third
    source, log, first, *files = task_materials(advisor, owner, "R12 有两版材料的独立来源", "r12-merge")
    due = (today - timedelta(days=3)).isoformat()
    advisor.request("PATCH", task_path(source), {"version": source["version"], "dueDate": due})
    topic = topic_with_members(advisor, owner, "R12 合并的共享课题", reader)
    same_members = topic_with_members(advisor, owner, "R12 名单相同但归属不同的课题", reader)
    target = create_task(advisor, owner, "R12 合并后的活跃待办", topicId=topic["id"], dueDate=due)
    different = create_task(advisor, owner, "R12 同名单的不同课题任务", topicId=same_members["id"])
    other_owner = create_task(advisor, reader, "R12 其他学生的独立任务")
    before = task_details(advisor, source)
    disposition(advisor, source, "merge", targetTaskId=source["id"], expected=INVALID)
    for left, right in ((source, other_owner), (source, target), (different, target)):
        disposition(advisor, left, "merge", targetTaskId=right["id"], expected=SCOPE_MISMATCH)
    assert task_details(advisor, source) == before
    assert_hidden(reader.client, source, log, files)

    journal = GUIDANCE["write_journal"](accounts, today - timedelta(days=7), source, PRIVATE_JOURNAL)
    guidance = GUIDANCE["request_help"](owner.client, PRIVATE_GUIDANCE, taskId=source["id"])
    assert PRIVATE_JOURNAL in json.dumps(owner.client.request("GET", journal), ensure_ascii=False)
    assert PRIVATE_GUIDANCE in json.dumps(GUIDANCE["guidance"](advisor, id=guidance["id"]), ensure_ascii=False)
    request = TRANSFER["create_request"](advisor, [source], topic)
    scope = TRANSFER["preview"](advisor, request)
    disposition(advisor, source, "merge", targetTaskId=target["id"], expected=SCOPE_MISMATCH)
    assert_hidden(reader.client, source, log, files)
    TRANSFER["assert_decided"](TRANSFER["decide"](advisor, request, "approve", scope), request, "approved")
    TRANSFER["assert_versions"](reader.client, source, log, owner, first, TRANSFER["SECOND_LOG"])
    for file in files:
        assert_download(reader.client, file)
    reader.client.request("GET", journal, **MISSING)
    reader.client.request("GET", f"guidance?id={guidance['id']}", **MISSING)
    assert reader.client.request("GET", task_path(source) + "/journal-links") == []

    pending = deadline_request(owner.client, target, (today + timedelta(days=7)).isoformat(), "目标尚有待审改期")
    disposition(advisor, source, "merge", targetTaskId=target["id"], expected=PENDING)
    assert task_details(advisor, target)["pendingDeadlineRequest"] == pending and pending["id"] in todo_ids(advisor)
    decide_deadline(advisor, target, pending, "rejected")
    before_merge = transition(owner.client, source, "pending_review")
    before_board = board_tasks(advisor, owner)
    assert before_board[source["id"]]["status"] == "pending_review" and before_board[source["id"]]["overdue"]
    assert before_board[target["id"]]["overdue"]
    target_materials = advisor.request("GET", task_path(target) + "/materials")
    target_discussion = advisor.request("GET", task_path(target) + "/discussion")
    assert disposition(advisor, source, "merge", targetTaskId=target["id"]) == {
        "state": "merged", "targetTaskId": target["id"],
    }
    assert_disposed(task_details(advisor, source), before_merge, "merge", "merged", accounts.advisor,
                    targetTaskId=target["id"])
    assert board_tasks(advisor, owner) == {key: item for key, item in before_board.items() if key != source["id"]}
    disposition(advisor, target, "merge", targetTaskId=source["id"], expected=TARGET_BLOCKED)
    assert advisor.request("GET", task_path(target) + "/materials") == target_materials
    assert advisor.request("GET", task_path(target) + "/discussion") == target_discussion
    assert task_details(reader.client, target)["mergeSources"] == [{"id": source["id"], "title": source["title"]}]
    for role in (advisor, owner.client, reader.client):
        TRANSFER["assert_versions"](role, source, log, owner, first, TRANSFER["SECOND_LOG"])
        for file in files:
            assert_download(role, file)
    for obj in (task_details(reader.client, target), task_details(reader.client, source),
                reader.client.request("GET", task_path(target) + "/materials"),
                reader.client.request("GET", task_path(target) + "/discussion")):
        GUIDANCE["expect_clipped"](obj, PRIVATE_JOURNAL, PRIVATE_GUIDANCE, guidance["id"])

    destination = topic_with_members(advisor, owner, "R12 只对目标新增读者的课题", newcomer)
    request = TRANSFER["create_request"](advisor, [target], destination)
    scope = TRANSFER["preview"](advisor, request)
    TRANSFER["assert_decided"](TRANSFER["decide"](advisor, request, "approve", scope), request, "approved")
    target_for_new_reader = task_details(newcomer.client, target)
    assert target_for_new_reader["mergeSources"] == []
    GUIDANCE["expect_clipped"](target_for_new_reader, source["id"], source["title"], *(file.filename for file in files))
    assert_hidden(newcomer.client, source, log, files)
    old_source = task_details(reader.client, source)
    GUIDANCE["expect_clipped"](old_source, target["id"], target["title"])
    assert_hidden(reader.client, target)
    change_members(advisor, topic, "remove", reader)
    assert_hidden(reader.client, source, log, files)
    assert_hidden(observer.client, source, log, files)
    disposition(reader.client, source, "resume", version=source["version"], expected=MISSING)
    assert source["id"] not in {task["id"] for task in reader.client.request("GET", "tasks")}
    print("R12 HTTP: 跨范围须先走 R10，合并不复制材料，范围变化后双向链接、旧地址和附件均按现行权限裁剪", flush=True)


def check_merge_race(accounts):
    advisor, peer, owner = accounts.advisor.client, accounts.peer.client, accounts.student
    first = create_task(advisor, owner, "R12 并发互为目标甲")
    second = create_task(advisor, owner, "R12 并发互为目标乙")

    def attempt(actor):
        source, target = (first, second) if actor is advisor else (second, first)
        return disposition(actor, source, "merge", version=source["version"], targetTaskId=target["id"],
                           expected={"status": (200, 409)})

    results = dict(race(attempt, advisor, peer))
    assert set(results) == {200, 409}, results
    assert results[409]["code"] in {STALE["code"], TARGET_BLOCKED["code"]}
    target, source = (first, second) if results[200]["targetTaskId"] == first["id"] else (second, first)
    assert results[200] == {"state": "merged", "targetTaskId": target["id"]}
    disposition(advisor, target, "merge", targetTaskId=source["id"], expected=TARGET_BLOCKED)
    retained, retired = (task_details(advisor, task) for task in (target, source))
    assert retained["task"]["disposition"] == {"state": "active"}
    assert retired["task"]["completedAt"] is None and retired["task"]["disposition"]["state"] == "merged"
    assert [row["kind"] for row in retired["timeline"]].count("disposition_changed") == 1
    work = board_tasks(advisor, owner)
    assert target["id"] in work and source["id"] not in work
    print("R12 HTTP: 两个导师并发反向合并，仅一项写入合并历史且工作台只保留同一项待办", flush=True)


def open_items(student, week, task):
    return [item for item in plans(student, week) if item["taskId"] == task["id"]
            and item["result"] not in {"completed", "cancelled"} and item["nextId"] is None]


def check_reopen_race(accounts, week):
    advisor, owner = accounts.advisor.client, accounts.student
    student = owner.client
    for attempt in range(3):
        task = create_task(advisor, owner, f"R12 同周计划重开竞争 {attempt + 1}")
        args = {"weekStart": week, "taskId": task["id"]}
        original = student.request("POST", WEEKLY, {**args, "goal": "保留的原事项"}, status=201)
        duplicate = student.request("POST", WEEKLY, {**args, "goal": "曾取消的第二项"}, status=201)
        path = f"{WEEKLY}/{duplicate['id']}"
        cancelled = student.request("PATCH", path, {"version": duplicate["version"], "result": "cancelled"})

        def attempt_write(actor):
            if actor is advisor:
                return disposition(actor, task, "to_plan", version=task["version"], weekStart=week,
                                   expected={"status": (200, 409)})
            return actor.request("PATCH", path, {"version": cancelled["version"], "result": None}, status=(200, 409))

        [(convert_status, converted), (reopen_status, reopened)] = race(attempt_write, advisor, student)
        active_ids = {item["id"] for item in open_items(student, week, task)}
        detail = task_details(advisor, task)["task"]
        if convert_status == 200:
            assert converted == {"state": "planned", "itemId": original["id"]}
            assert detail["disposition"]["state"] == "planned" and active_ids == {original["id"]}
        else:
            assert converted["code"] in {PLAN_CONFLICT["code"], STALE["code"]}
            assert detail["disposition"]["state"] == "active"
            assert active_ids == ({original["id"], reopened["id"]} if reopen_status == 200 else {original["id"]})


def check_reopen_after_transfer(accounts, week):
    advisor, original, successor = accounts.advisor.client, accounts.student, accounts.third
    task = create_task(advisor, original, "R12 转派前只有原执行人可读的任务")
    former = original.client.request("POST", WEEKLY, {
        "weekStart": week, "goal": "原执行人仍能自行维护的周目标", "taskId": task["id"],
    }, status=201)
    former_path = f"{WEEKLY}/{former['id']}"
    cancelled = original.client.request("PATCH", former_path, {"version": former["version"], "result": "cancelled"})
    TRANSFER["reassign"](advisor, task, successor)
    new_plan = disposition(advisor, task, "to_plan", weekStart=week)
    assert new_plan["state"] == "planned" and new_plan["itemId"] != former["id"]
    [hidden] = [item for item in plans(original.client, week) if item["id"] == former["id"]]
    assert hidden == {**cancelled, "taskId": None} and hidden["taskLinked"]
    original.client.request("GET", task_path(task), **MISSING)
    GUIDANCE["expect_clipped"](hidden, task["id"], task["title"], new_plan["itemId"])

    reopened = original.client.request("PATCH", former_path, {"version": hidden["version"], "result": None})
    assert reopened == {**hidden, "version": hidden["version"] + 1, "result": None}
    assert reopened in plans(original.client, week)
    GUIDANCE["expect_clipped"](reopened, task["id"], task["title"], new_plan["itemId"])
    original.client.request("GET", task_path(task), **MISSING)
    denied_carry = original.client.request("POST", former_path + "/carry", {"version": reopened["version"]}, **MISSING)
    GUIDANCE["expect_clipped"](denied_carry, task["id"], task["title"], new_plan["itemId"])
    assert reopened in plans(original.client, week)
    [retained] = open_items(successor.client, week, task)
    assert retained["id"] == new_plan["itemId"] and retained["goal"] == task["title"]
    print("R12 HTTP: 原执行人可重开已取消的个人事项，旧任务与新执行人的计划仍不可见", flush=True)


def check_week_conversion(accounts, today, week):
    advisor, peer, owner = accounts.advisor.client, accounts.peer.client, accounts.student
    student, reader = owner.client, accounts.other.client
    topic = topic_with_members(advisor, owner, "R12 转入个人计划的共享课题", accounts.other)
    source, log, first, *files = task_materials(advisor, owner, "R12 转计划只带任务名称", "r12-plan", source=topic)
    due = (today - timedelta(days=1)).isoformat()
    advisor.request("PATCH", task_path(source), {"version": source["version"], "dueDate": due})
    before = transition(student, source, "pending_review")
    before_items = plans(student, week)
    before_board = board_tasks(advisor, owner)
    before_task_ids = {task["id"] for task in student.request("GET", "tasks")}
    assert before_board[source["id"]]["overdue"] and before_board[source["id"]]["status"] == "pending_review"
    later = (today - timedelta(days=today.weekday()) + timedelta(days=7)).isoformat()
    before_later = plans(student, later)
    sunday = (today - timedelta(days=today.weekday() + 1)).isoformat()
    disposition(advisor, source, "to_plan", weekStart=sunday, expected=INVALID)
    version = before["task"]["version"]

    def attempt(actor):
        return disposition(actor, source, "to_plan", version=version, weekStart=week, note="以后按周推进")

    [(first_status, result), (second_status, repeated)] = race(attempt, advisor, peer)
    assert first_status == second_status == 200 and repeated == result
    assert result["state"] == "planned" and result["itemId"]
    assert attempt(advisor) == result
    disposition(advisor, source, "to_plan", version=version, weekStart=later, note="以后按周推进", expected=STALE)
    disposition(advisor, source, "to_plan", version=version, weekStart=week, note="不同参数不能复用成功重试", expected=STALE)
    disposition(advisor, source, "to_plan", weekStart=later, expected=BLOCKED)
    assert plans(student, later) == before_later
    [item] = [item for item in plans(student, week) if item["id"] not in {old["id"] for old in before_items}]
    assert item["id"] == result["itemId"] and item["goal"] == source["title"] and item["dueDate"] is None
    assert item["taskId"] == source["id"] and item["taskLinked"] and item["result"] is None
    assert plans(advisor, week, owner) == plans(student, week)
    detail = task_details(advisor, source)
    assert_disposed(detail, before, "to_plan", "planned",
                    next(member for member in (accounts.advisor, accounts.peer)
                         if member.id == detail["timeline"][-1]["actor"]["id"]),
                    itemId=item["id"], weekStart=week)
    assert board_tasks(advisor, owner) == {key: item for key, item in before_board.items() if key != source["id"]}
    assert {task["id"] for task in student.request("GET", "tasks")} == before_task_ids
    reader.request("GET", f"{WEEKLY}?{urlencode({'weekStart': week, 'studentId': owner.id})}", **MISSING)
    GUIDANCE["expect_clipped"](task_details(reader, source), item["id"])
    GUIDANCE["expect_clipped"](item, TRANSFER["FIRST_LOG"], TRANSFER["SECOND_LOG"],
                               TRANSFER["FIRST_DISCUSSION"], *(file.filename for file in files))
    TRANSFER["assert_versions"](student, source, log, owner, first, TRANSFER["SECOND_LOG"])
    for file in files:
        assert_download(student, file)
    student.request("POST", WEEKLY, {"weekStart": later, "goal": "不得制造新待办",
                                    "taskId": source["id"]}, status=(404, 409))
    assert plans(student, later) == before_later
    carried = student.request("POST", f"{WEEKLY}/{item['id']}/carry", {
        "version": item["version"], "weekStart": later, "goal": "R12 延续同一来源的复核安排",
    }, status=201)
    assert carried["taskId"] == source["id"] and carried["taskLinked"] and carried["previousId"] == item["id"]
    assert carried["weekStart"] == later and carried["result"] is None
    [previous] = [row for row in plans(student, week) if row["id"] == item["id"]]
    assert previous["taskId"] == source["id"] and previous["nextId"] == carried["id"]
    assert open_items(student, week, source) == [] and open_items(student, later, source) == [carried]
    done = student.request("PATCH", f"{WEEKLY}/{carried['id']}", {"version": carried["version"], "result": "completed"})
    assert done["result"] == "completed" and task_details(advisor, source) == detail

    existing = create_task(advisor, owner, "R12 转计划复用原条目")
    original = student.request("POST", WEEKLY, {"weekStart": week, "goal": "已有个人目标",
                                                 "taskId": existing["id"]}, status=201)
    duplicate = student.request("POST", WEEKLY, {"weekStart": week, "goal": "第二条关联事项",
                                                  "taskId": existing["id"]}, status=201)
    before_conflict = task_details(advisor, existing)
    disposition(advisor, existing, "to_plan", weekStart=week, expected=PLAN_CONFLICT)
    assert task_details(advisor, existing) == before_conflict
    duplicate_path = f"{WEEKLY}/{duplicate['id']}"
    cancelled = student.request("PATCH", duplicate_path, {"version": duplicate["version"], "result": "cancelled"})
    outcome = disposition(advisor, existing, "to_plan", weekStart=week)
    assert outcome == {"state": "planned", "itemId": original["id"]}
    [active] = open_items(student, week, existing)
    assert active["id"] == original["id"] and active["goal"] == original["goal"]
    student.request("PATCH", duplicate_path, {"version": cancelled["version"], "result": None}, status=409)
    assert open_items(student, week, existing) == [active] and cancelled in plans(student, week)
    check_reopen_race(accounts, week)
    print("R12 HTTP: 并发同参转计划仅生成一项，可安全重试，复用既有安排并阻止重复安排", flush=True)


def check_report_disposition(db, accounts, today):
    advisor, owner = accounts.advisor.client, accounts.fourth
    student = owner.client
    current = today - timedelta(days=today.weekday())
    previous = current - timedelta(days=7)
    sunday = current - timedelta(days=1)
    prior_membership = previous - timedelta(days=1)
    query(db, f"""
        BEGIN;
        UPDATE labtrack.weekly_report_settings SET enabled_at = '{prior_membership} 12:00:00+08';
        UPDATE labtrack.weekly_report_membership SET started_at = '{prior_membership} 12:00:00+08'
        WHERE student_id = '{UUID(owner.id)}' AND ended_at IS NULL;
        COMMIT;
    """)
    target = create_task(advisor, owner, "R12 周报合并保留的目标")

    def arrange(action, phase, *, overdue=False):
        title = f"R12 周报处置 {action} {phase}"
        original_work = f"{title} 前已经保存的实验观察"
        fields = {"dueDate": prior_membership.isoformat()} if overdue else {}
        task = create_task(advisor, owner, title, **fields)
        transition(student, task, "in_progress")
        log = add_log(student, task, document(original_work))
        transition(student, task, "pending_review")
        task_id, log_id = UUID(task["id"]), UUID(log["id"])
        ordinary_event = f"{previous + timedelta(days=2)} 12:00:00+08"
        before_boundary = f"{sunday} 23:59:59+08"
        boundary = f"{current} 00:00:00+08"
        query(db, f"""
            BEGIN;
            UPDATE labtrack.task_event SET occurred_at = '{ordinary_event}' WHERE task_id = '{task_id}';
            UPDATE labtrack.task_log SET created_at = '{ordinary_event}', updated_at = '{ordinary_event}'
                WHERE id = '{log_id}';
            UPDATE labtrack.task_log_version SET saved_at = '{ordinary_event}' WHERE log_id = '{log_id}';
            COMMIT;
        """)
        options = {"pause": {"reviewOn": today.isoformat()}, "merge": {"targetTaskId": target["id"]},
                   "to_plan": {"weekStart": previous.isoformat()}, "stop": {"note": STOP_NOTE}}
        disposition(advisor, task, action, **options[action])
        event = task_details(advisor, task)["timeline"][-1]
        date_of_event = boundary if phase == "next" else before_boundary
        query(db, f"UPDATE labtrack.task_event SET occurred_at = '{date_of_event}' WHERE id = '{UUID(event['id'])}'")
        if phase == "resumed":
            disposition(advisor, task, "resume")
            resume = task_details(advisor, task)["timeline"][-1]
            query(db, f"UPDATE labtrack.task_event SET occurred_at = '{boundary}' WHERE id = '{UUID(resume['id'])}'")
        return task, log, original_work, event

    early_pause = arrange("pause", "resumed", overdue=True)
    late_pause = arrange("pause", "next")
    terminal = [arrange("stop", "inside", overdue=True), arrange("merge", "inside"), arrange("to_plan", "inside")]
    historical = student.request("GET", f"reports/{owner.id}/{previous}")
    current_report = student.request("GET", f"reports/{owner.id}/{current}")
    aggregate_kinds = {"overdue", "awaiting_review"}

    def records(report, task):
        return [row for row in report["tasks"] if row["taskId"] == task["id"]]

    for fixture in [early_pause, late_pause, *terminal]:
        task, log, original_work, event = fixture
        old = records(historical, task)
        now = records(current_report, task)
        [work] = [row for row in old if row["id"] == log["id"] and row["kind"] == "task_log"]
        assert work["summary"] == original_work and work["canCite"]
        actual_event_report = now if fixture is late_pause else old
        [retained_event] = [row for row in actual_event_report if row["id"] == event["id"]]
        assert retained_event["kind"] == "disposition_changed" and retained_event["status"] == "pending_review"
        if fixture is late_pause:
            assert {row["kind"] for row in old} & aggregate_kinds == {"awaiting_review"}
        else:
            assert not {row["kind"] for row in old} & aggregate_kinds, task["title"]
        if fixture is early_pause:
            assert {row["kind"] for row in now} & aggregate_kinds == {"overdue"}
        else:
            assert not {row["kind"] for row in now} & aggregate_kinds, task["title"]
    print("R12 HTTP: 周报按北京时间周末的处置状态统计，并保留任务事件及当周进度日志", flush=True)


def prepare_browser(accounts, today):
    advisor, owner, reader = accounts.advisor.client, accounts.student, accounts.other
    topic = topic_with_members(advisor, owner, "R12 浏览器课题", reader)
    source, log, _, *files = task_materials(advisor, owner, "R12 浏览器合并的来源任务", "r12-browser", source=topic)
    target = create_task(advisor, owner, "R12 浏览器合并后继续的任务", topicId=topic["id"])
    waiting = create_task(advisor, owner, "R12 浏览器等待处置的任务", dueDate=(today - timedelta(days=2)).isoformat())
    transition(owner.client, waiting, "in_progress")
    requested, review = (today + timedelta(days=8)).isoformat(), (today + timedelta(days=2)).isoformat()
    pending = deadline_request(owner.client, waiting, requested, "R12 浏览器待审改期的仪器原因")
    guidance = GUIDANCE["request_help"](owner.client, "R12 暂缓期间仍可回看的私人指导", taskId=waiting["id"])
    planned = create_task(advisor, accounts.fourth, "R12 浏览器转周计划的任务")
    stale_plan = create_task(advisor, owner, "R12 浏览器旧弹窗里的转计划")
    week = (today - timedelta(days=today.weekday()) + timedelta(days=7)).isoformat()
    merge_topic = topic_with_members(advisor, owner, "R12 浏览器两个同名目标的课题", reader)
    merge_source = create_task(advisor, owner, "R12 导师区分合并目标的来源", topicId=merge_topic["id"])
    target_title = "R12 浏览器同名合并目标"
    pending_target = create_task(advisor, reader, target_title, topicId=merge_topic["id"], dueDate=requested)
    editable_target = create_task(advisor, owner, target_title, topicId=merge_topic["id"], dueDate=review)
    deadline_request(reader.client, pending_target, (today + timedelta(days=10)).isoformat(), "同名目标先处理延期")
    return {
        "source": {"id": source["id"], "title": source["title"], "logId": log["id"]},
        "target": target, "waiting": waiting, "topic": topic, "readerName": reader.person["name"],
        "pending": pending, "review": review, "file": {"url": files[1].url, "filename": files[1].filename},
        "guidance": {"id": guidance["id"], "question": guidance["question"]},
        "logText": TRANSFER["SECOND_LOG"], "planned": planned, "planOwner": accounts.fourth.id, "week": week,
        "owner": {"id": owner.id, "name": owner.person["name"]}, "successor": {"id": reader.id, "name": reader.person["name"]},
        "stalePlan": stale_plan, "mergeConflict": {"source": merge_source, "pending": pending_target, "editable": editable_target},
    }


def test_r12(db, _origin, accounts):
    today = today_for(accounts.student)
    week = (today - timedelta(days=today.weekday())).isoformat()
    check_pause_and_stop(accounts, today, week)
    check_merge_and_scope(accounts, today)
    check_merge_race(accounts)
    check_week_conversion(accounts, today, week)
    check_report_disposition(db, accounts, today)
    check_reopen_after_transfer(accounts, week)
    return prepare_browser(accounts, today)
