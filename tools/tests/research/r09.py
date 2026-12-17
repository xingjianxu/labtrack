"""Exercise private guidance and shared task discussions over leased HTTP."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import json
import os
from pathlib import Path
import runpy
from threading import Barrier
from urllib.parse import urlencode
from uuid import UUID, uuid4

from host_db import query

TOOLS = Path(__file__).resolve().parents[2]
JOURNALS = runpy.run_path(str(TOOLS / "test-journals"))
MATERIALS = runpy.run_path(str(TOOLS / "test-task-materials"))
raw_request = MATERIALS["raw_request"]
document = MATERIALS["document"]
fixture_pdf = MATERIALS["fixture_pdf"]
EXPECTED_MIGRATION = 36

JOURNAL_BODY = "R09 只在本人实验日志保存的样品原始数值"
JOURNAL_COMMENT = "R09 这是仅对本人可见的导师日志留言"
LINK_LABEL = "R09 日志里的私人链接标记"
LINK_URL = "https://example.test/private-instrument-record"
WEEKLY_GOAL = "R09 不随任务共享的个人周计划原目标"
TASK_LOG = "R09 课题成员可以读取的任务进度日志"
EXCERPT = "连续三次读数方向一致"
QUESTION = f"R09 私下请教：{EXCERPT}，但异常组尚待复查"
ATTEMPTS = "R09 私下尝试：重新核对样品编号和操作设置"
NEED = "R09 私下请求：请判断是否需要回看留存原始读数"
REPLY = "R09 私密回复：先逐项核对样品和仪器设置"
STUDENT_REPLY = "R09 私密追问：样品和仪器设置均已逐项复核"
FOLLOW_UP = "R09 私密决定：下周收齐原始读数后复查"
RESOLUTION = "R09 私密结果：完成校准并重测，异常已经消失"
DISCUSSION_COMMENT = "R09 任务讨论：下一轮将补充公开的校准情况"
AFTER_PREVIEW = "R09 预览之后发布的一条新的任务发言"
BROWSER_EXCERPT = "误差已回到允许范围"
BROWSER_BODY = f"R09 浏览器个人日志：{BROWSER_EXCERPT}，余下原始数据仍留在私人日志"

# The test runner imports this module before it starts either leased server.
file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
for purpose in ("student_material", "advisor_reference"):
    file_policies[f"task.{purpose}"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)


def seed(binary, origin):
    accounts = JOURNALS["seed"](binary, origin)
    person = accounts.admin.request("POST", "people", {
        "name": accounts.student.person["name"], "kind": "student",
    }, status=201)
    client, account_id = JOURNALS["fixtures"]["setup_account"](
        accounts.admin, origin, person["id"], person["version"], "guidance-outsider@example.test",
        complete_student=True,
    )
    accounts.outsider = JOURNALS["Member"](client, person, account_id)
    return accounts


def assign_advisor(admin, member, advisor):
    path = f"people/{member.id}"
    version = admin.request("GET", path)["version"]
    admin.request("PATCH", path, {"version": version, "advisorId": advisor.id})


def today_for(student):
    return date.fromisoformat(student.client.request("GET", "journals")["today"])


def create_task(advisor, student, title, **fields):
    return advisor.request("POST", "tasks", {"assigneeId": student.id, "title": title, **fields},
                           status=201)["task"]


def upload(actor, task_id, purpose, label):
    payload = fixture_pdf(label)
    response, _ = raw_request(actor, "POST",
                              f"/api/file-owners/task/{task_id}/{purpose}/files?filename={label}.pdf",
                              201, payload)
    return f"/api/files/{json.loads(response)['id']}", payload


def add_task_materials(accounts, task):
    student, advisor = accounts.student.client, accounts.advisor.client
    path = f"tasks/{task['id']}"
    student.request("POST", path + "/status", {"version": task["version"], "status": "in_progress"})
    log = student.request("POST", path + "/logs", {"blocks": document(TASK_LOG)}, status=201)
    files = [upload(student, task["id"], "student_material", "r09-student-material"),
             upload(advisor, task["id"], "advisor_reference", "r09-advisor-reference")]
    return log, files


def write_journal(accounts, day, task, body=JOURNAL_BODY, *, include_link=False):
    student, advisor = accounts.student, accounts.advisor.client
    path = f"journals/{student.id}/{day}"
    before = student.client.request("GET", path)
    legacy = day < today_for(student)
    if legacy:
        request = student.client.request("POST", path + "/requests", {"reason": "补录指导场景的实验观察"})
        before = advisor.request("POST", path + "/decision", {
            "requestId": request["requests"][-1]["id"], "approve": True,
        })
    blocks = document(body)
    if include_link:
        blocks[0]["content"].append({"type": "link", "href": LINK_URL,
                                     "content": [{"type": "text", "text": LINK_LABEL}]})
    saved = student.client.request("PUT", path, {"revision": before["revision"], "blocks": blocks})
    linked = student.client.request("PUT", path + "/tasks", {
        "revision": saved["revision"], "taskIds": [task["id"]],
    })
    if legacy:
        student.client.request("POST", path + "/finish", {"revision": linked["revision"]})
    advisor.request("POST", path + "/comments", {"text": JOURNAL_COMMENT})
    return path


def create_weekly_item(student, day, task):
    week = (day - timedelta(days=day.weekday())).isoformat()
    item = student.client.request("POST", "weekly-items", {
        "weekStart": week, "goal": WEEKLY_GOAL, "taskId": task["id"],
    }, status=201)
    params = urlencode({"weekStart": week, "studentId": student.id})
    return f"weekly-items?{params}", item


def prepare_previous(_db, _origin, accounts):
    student, advisor = accounts.student, accounts.advisor.client
    task = create_task(advisor, student, "R09 升级前已有材料和日志的任务")
    task_path = f"tasks/{task['id']}"
    _, files = add_task_materials(accounts, task)
    day = today_for(student) - timedelta(days=14)
    journal_path = write_journal(accounts, day, task, "R09 升级前已经锁定的实验日志")
    weekly_path, item = create_weekly_item(student, day, task)
    paths = [task_path, task_path + "/materials", task_path + "/journal-links",
             journal_path, journal_path + "/tasks", weekly_path, "notifications"]
    before = {path: student.client.request("GET", path) for path in paths}
    assert before[weekly_path] == [item]
    assert before[journal_path]["versions"][0]["taskIds"] == [task["id"]]

    def verify():
        for path, result in before.items():
            assert student.client.request("GET", path) == result, f"upgrade changed data at {path}"
        for file_path, payload in files:
            assert raw_request(student.client, "GET", file_path, 200)[0] == payload
            raw_request(accounts.other.client, "GET", file_path, 404, code="NOT_FOUND")
        assert guidance(student.client, taskId=task["id"]) == []
        assert student.client.request("GET", task_path + "/discussion") == {"canPost": True, "items": []}

    return verify


def guidance(actor, *, expected=None, **filters):
    suffix = "?" + urlencode(filters) if filters else ""
    return actor.request("GET", "guidance" + suffix, **(expected or {}))


def request_help(actor, question, **fields):
    return actor.request("POST", "guidance", {"question": question, **fields}, status=201)


def post_discussion(actor, path, *, status=201, code=None, **fields):
    return actor.request("POST", path, fields, status=status, code=code)


def expect_clipped(response, *private):
    serialized = json.dumps(response, ensure_ascii=False)
    for marker in private:
        assert marker not in serialized, f"unexpected disclosure of {marker!r}"


def new_notices(actor, before):
    current = actor.request("GET", "notifications")["items"]
    return [notice for notice in current if notice["id"] not in before]


def notice_ids(actor):
    return {notice["id"] for notice in actor.request("GET", "notifications")["items"]}


def expect_notice(actor, before, *private):
    [notice] = new_notices(actor, before)
    expect_clipped(notice["message"], *private)


def expect_history(entry, thread, actor):
    for field in ("version", "state", "reviewOn", "decision", "result"):
        assert entry[field] == thread[field], f"history did not retain {field}"
    assert entry["actor"]["id"] == actor.id and entry["actor"]["name"] == actor.person["name"]
    assert entry["actor"]["kind"] == actor.person["kind"] and entry["occurredAt"]


def start_guidance(accounts, day, task):
    student, advisor, peer = accounts.student, accounts.advisor.client, accounts.peer.client
    assign_advisor(accounts.admin, student, accounts.advisor)
    directed, other = notice_ids(advisor), notice_ids(peer)
    thread = request_help(student.client, QUESTION, taskId=task["id"], journalDate=str(day),
                          attempts=ATTEMPTS, need=NEED)
    assert thread["studentId"] == student.id and thread["taskId"] == task["id"]
    assert thread["journalDate"] == str(day) and thread["question"] == QUESTION
    assert thread["attempts"] == ATTEMPTS and thread["need"] == NEED
    assert thread["state"] == "open" and thread["reviewOn"] is None and thread["version"] == 1
    assert thread["decision"] is None and thread["result"] is None and thread["replies"] == []
    assert thread["canShareExcerpt"] is True
    [opened] = thread["history"]
    expect_history(opened, thread, student)
    assert guidance(student.client, journalDate=day) == [thread]
    assert guidance(student.client, taskId=task["id"]) == [thread]
    assert guidance(advisor, studentId=student.id, state="open") == [{**thread, "canShareExcerpt": False}]

    expect_notice(advisor, directed, QUESTION, ATTEMPTS, NEED, task["title"], str(day))
    assert new_notices(peer, other) == []

    before_unassigned = {actor: notice_ids(actor) for actor in (advisor, peer)}
    unassigned_student = accounts.outsider.client
    student_inbox = notice_ids(unassigned_student)
    unassigned = request_help(unassigned_student, "R09 无指导导师时仍需送达的求助")
    assert unassigned["canShareExcerpt"] is False
    for actor, before in before_unassigned.items():
        expect_notice(actor, before, unassigned["question"])
    just_created = {actor: notice_ids(actor) for actor in (advisor, peer)}
    fallback_reply = "R09 无有效导师时仍需送达的学生回复"
    unassigned_student.request("POST", f"guidance/{unassigned['id']}/replies",
                               {"version": unassigned["version"], "body": fallback_reply}, status=201)
    for actor, before in just_created.items():
        expect_notice(actor, before, unassigned["question"], fallback_reply)
    assert new_notices(unassigned_student, student_inbox) == []
    return thread


def race_actions(actors, action):
    ready = Barrier(len(actors), timeout=5)

    def attempt(actor):
        ready.wait()
        result = action(actor)
        return actor.status, result

    with ThreadPoolExecutor(max_workers=len(actors)) as pool:
        return list(pool.map(attempt, actors))


def follow_guidance(origin, accounts, thread, day):
    student, advisor, peer = accounts.student.client, accounts.advisor.client, accounts.peer.client
    path = f"guidance/{thread['id']}"
    student_before, advisor_before, peer_before = (notice_ids(actor) for actor in (student, advisor, peer))
    reply = advisor.request("POST", path + "/replies", {"version": thread["version"], "body": REPLY}, status=201)
    assert reply["version"] == thread["version"] + 1
    [entry] = reply["replies"]
    assert entry["body"] == REPLY and entry["author"]["id"] == accounts.advisor.id
    assert reply["history"] == thread["history"] and reply["canShareExcerpt"] is False
    expect_notice(student, student_before, QUESTION, REPLY)
    assert new_notices(advisor, advisor_before) == [] and new_notices(peer, peer_before) == []

    student_before = notice_ids(student)
    student_reply = student.request("POST", path + "/replies", {
        "version": reply["version"], "body": STUDENT_REPLY,
    }, status=201)
    assert student_reply["version"] == reply["version"] + 1
    [original, continuation] = student_reply["replies"]
    assert original == entry and continuation["body"] == STUDENT_REPLY
    assert continuation["author"]["id"] == accounts.student.id and student_reply["history"] == thread["history"]
    expect_notice(advisor, advisor_before, QUESTION, STUDENT_REPLY)
    assert new_notices(student, student_before) == [] and new_notices(peer, peer_before) == []

    review_day = str(day + timedelta(days=7))
    follow_up = {"version": student_reply["version"], "state": "following", "reviewOn": review_day, "decision": FOLLOW_UP}
    student.request("PATCH", path, follow_up, status=403, code="FORBIDDEN")
    advisor_before = notice_ids(advisor)
    results = race_actions((advisor, peer), lambda actor: actor.request("PATCH", path, follow_up, status=(200, 409)))
    assert sorted(status for status, _ in results) == [200, 409]
    outcomes = dict(results)
    assert outcomes[409]["code"] == "STALE_VERSION"
    following = outcomes[200]
    assert following["state"] == "following" and following["reviewOn"] == review_day
    assert following["replies"] == [entry, continuation] and following["decision"] == FOLLOW_UP
    assert following["version"] == student_reply["version"] + 1 and following["result"] is None
    [opened, review] = following["history"]
    assert opened == thread["history"][0]
    winner = accounts.advisor if results[0][0] == 200 else accounts.peer
    expect_history(review, following, winner)
    assert following["canShareExcerpt"] is False
    expect_notice(student, student_before, QUESTION, FOLLOW_UP, REPLY, STUDENT_REPLY)
    assert new_notices(advisor, advisor_before) == [] and new_notices(peer, peer_before) == []
    assert guidance(student, id=thread["id"]) == [{**following, "canShareExcerpt": True}]
    assert guidance(advisor, id=thread["id"]) == [following]
    assert guidance(advisor, studentId=accounts.student.id, state="open") == []
    assert guidance(advisor, studentId=accounts.student.id, state="following") == [following]
    anonymous = type(student)(origin)
    guidance(anonymous, expected={"status": 401, "code": "UNAUTHENTICATED"})
    anonymous.request("POST", path + "/replies", {"version": following["version"], "body": "匿名回复"},
                      status=401, code="UNAUTHENTICATED")
    return following


def finish_guidance(accounts, following):
    student, advisor, peer = accounts.student.client, accounts.advisor.client, accounts.peer.client
    path = f"guidance/{following['id']}"
    resolution = {"version": following["version"], "state": "resolved", "result": RESOLUTION}
    student_before, advisor_before, peer_before = (notice_ids(actor) for actor in (student, advisor, peer))
    student.request("PATCH", path, {**resolution, "result": " "}, status=422, code="INVALID_FIELDS")
    closed = student.request("PATCH", path, resolution)
    assert closed["state"] == "resolved" and closed["reviewOn"] == following["reviewOn"]
    assert closed["replies"] == following["replies"] and closed["decision"] == FOLLOW_UP
    assert closed["result"] == RESOLUTION and closed["canShareExcerpt"] is True
    assert closed["version"] == following["version"] + 1
    assert closed["history"][:-1] == following["history"]
    expect_history(closed["history"][-1], closed, accounts.student)
    assert guidance(student, id=closed["id"]) == [closed]
    assert guidance(advisor, id=closed["id"]) == [{**closed, "canShareExcerpt": False}]
    assert guidance(student, state="following") == []
    expect_notice(advisor, advisor_before, QUESTION, FOLLOW_UP, RESOLUTION)
    assert new_notices(student, student_before) == [] and new_notices(peer, peer_before) == []
    student.request("POST", path + "/replies", {"version": closed["version"], "body": "迟到的回复"},
                    status=409, code="GUIDANCE_RESOLVED")
    return closed


def check_denied_private_sources(actor, thread, journal_path, weekly, *, task_id, can_read_task=False):
    path = f"guidance/{thread['id']}"
    private = (thread["id"], QUESTION, ATTEMPTS, NEED, REPLY, STUDENT_REPLY, FOLLOW_UP, RESOLUTION,
               JOURNAL_BODY, JOURNAL_COMMENT, WEEKLY_GOAL)
    hide = {"status": 404, "code": "NOT_FOUND"}
    for response in (
        guidance(actor),
        guidance(actor, expected=hide, id=thread["id"]),
        actor.request("POST", path + "/replies", {"version": thread["version"], "body": "越权回复"}, **hide),
        actor.request("PATCH", path, {"version": thread["version"], "state": "resolved", "result": "越权处理"}, **hide),
        actor.request("GET", journal_path, **hide),
        actor.request("GET", journal_path + "/tasks", **hide),
        actor.request("GET", weekly, **hide),
        actor.request("GET", "notifications"),
    ):
        expect_clipped(response, *private)
    if can_read_task:
        assert guidance(actor, taskId=task_id) == []
    else:
        expect_clipped(guidance(actor, taskId=task_id, expected=hide), *private)


def share_excerpts(db, origin, accounts, task, journal_path, day, following):
    student, advisor = accounts.student.client, accounts.advisor.client
    path = f"tasks/{task['id']}/discussion"
    assert student.request("GET", path) == {"canPost": True, "items": []}
    assert advisor.request("GET", path) == {"canPost": True, "items": []}
    assert accounts.admin.request("GET", path) == {"canPost": False, "items": []}
    accounts.admin.request("POST", path, {"kind": "comment", "body": "管理员发言"}, status=403, code="FORBIDDEN")
    for actor in (accounts.other.client, accounts.outsider.client):
        actor.request("GET", path, status=404, code="NOT_FOUND")
    comment = post_discussion(advisor, path, kind="comment", body=DISCUSSION_COMMENT)
    assert comment["author"]["id"] == accounts.advisor.id and comment["body"] == DISCUSSION_COMMENT

    source = {"kind": "guidance", "id": following["id"], "field": "question"}
    for invalid_body in ("未选中的文本", REPLY):
        post_discussion(student, path, status=422, code="INVALID_FIELDS",
                        kind="excerpt_preview", source=source, body=invalid_body)
    post_discussion(student, path, status=404, code="NOT_FOUND", kind="excerpt_confirm", previewId=str(uuid4()))
    preview = post_discussion(student, path, status=200, kind="excerpt_preview", source=source, body=EXCERPT)
    assert preview["body"] == EXCERPT and set(preview) == {"previewId", "body", "expiresAt"}
    assert student.request("GET", path) == {"canPost": True, "items": [comment]}
    other_task = create_task(advisor, accounts.student, "R09 防止跨任务确认的独立任务")
    confirmation = {"kind": "excerpt_confirm", "previewId": preview["previewId"]}
    post_discussion(student, f"tasks/{other_task['id']}/discussion", status=404, code="NOT_FOUND", **confirmation)
    post_discussion(student, path, status=422, code="INVALID_FIELDS", **confirmation, body="确认期间篡改的内容")
    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": accounts.student.account_id})
    try:
        assert accounts.admin.request("GET", path)["canPost"]
        post_discussion(accounts.admin, path, status=404, code="NOT_FOUND", **confirmation)
    finally:
        accounts.admin.request("DELETE", "session/impersonation")

    separate = type(student)(origin)
    for cookie in student.cookies:
        separate.cookies.set_cookie(cookie)
    results = race_actions((student, separate), lambda actor: post_discussion(actor, path, status=(201, 409), **confirmation))
    assert sorted(status for status, _ in results) == [201, 409]
    outcome = dict(results)
    assert outcome[409]["code"] == "DISCUSSION_PREVIEW_STALE"
    published = outcome[201]
    assert published["body"] == EXCERPT and published["author"]["id"] == accounts.student.id
    assert set(published) == {"id", "body", "author", "createdAt"}

    journal_excerpt = "样品原始数值"
    journal_source = {"kind": "journal", "date": str(day)}
    for link in (LINK_LABEL, LINK_URL):
        post_discussion(student, path, status=422, code="INVALID_FIELDS",
                        kind="excerpt_preview", source=journal_source, body=link)
    stale = post_discussion(student, path, status=200, kind="excerpt_preview", source=journal_source, body=journal_excerpt)
    latest = student.request("GET", journal_path)
    student.request("PUT", journal_path, {"revision": latest["revision"], "blocks": document(JOURNAL_BODY + "（已修订）")})
    post_discussion(student, path, status=409, code="DISCUSSION_PREVIEW_STALE",
                    kind="excerpt_confirm", previewId=stale["previewId"])
    assert student.request("GET", path)["items"] == [comment, published]
    expired = post_discussion(student, path, status=200, kind="excerpt_preview", source=journal_source, body=journal_excerpt)
    expired_id = UUID(expired["previewId"])
    assert query(db, f"""
        UPDATE labtrack.task_discussion_preview
        SET expires_at=clock_timestamp()-interval '1 minute'
        WHERE id='{expired_id}' AND consumed_at IS NULL RETURNING id
    """) == str(expired_id)
    post_discussion(student, path, status=409, code="DISCUSSION_PREVIEW_STALE",
                    kind="excerpt_confirm", previewId=expired["previewId"])
    current = post_discussion(student, path, status=200, kind="excerpt_preview", source=journal_source, body=journal_excerpt)
    journal_post = post_discussion(student, path, kind="excerpt_confirm", previewId=current["previewId"])
    assert journal_post["body"] == journal_excerpt and set(journal_post) == set(published)
    discussion = student.request("GET", path)
    assert discussion == {"canPost": True, "items": [comment, published, journal_post]}
    expect_clipped(discussion, QUESTION, ATTEMPTS, NEED, REPLY, FOLLOW_UP, JOURNAL_BODY, JOURNAL_COMMENT,
                   following["id"], preview["previewId"], current["previewId"], str(day) + "\"", journal_path,
                   LINK_LABEL, LINK_URL)
    return discussion["items"]


def direct_advisor_record(accounts, day, task):
    advisor, student = accounts.advisor.client, accounts.student.client
    recorded = request_help(advisor, "R09 单独谈话的书面记录", studentId=accounts.student.id,
                            taskId=task["id"], decision="下次提交前复查", reviewOn=str(day + timedelta(days=7)))
    assert recorded["studentId"] == accounts.student.id and recorded["state"] == "following"
    assert recorded["decision"] == "下次提交前复查" and recorded["journalDate"] is None
    assert recorded["canShareExcerpt"] is False and recorded["result"] is None
    [created] = recorded["history"]
    expect_history(created, recorded, accounts.advisor)
    assert guidance(student, id=recorded["id"]) == [recorded]
    post_discussion(student, f"tasks/{task['id']}/discussion", status=404, code="NOT_FOUND",
                    kind="excerpt_preview", source={"kind": "guidance", "id": recorded["id"], "field": "question"},
                    body="单独谈话的书面记录")


def check_transfer(accounts, day):
    advisor, student, successor = accounts.advisor.client, accounts.student.client, accounts.other.client
    task = create_task(advisor, accounts.student, "R09 转派前关联过私密指导的任务")
    path = f"tasks/{task['id']}"
    thread = request_help(student, "R09 已转派任务里的原执行人私密问题", taskId=task["id"], journalDate=str(day))
    discussion = post_discussion(student, path + "/discussion", kind="comment", body="R09 转派前的公开发言")
    current = advisor.request("GET", path)["task"]
    advisor.request("POST", path + "/reassign", {"version": current["version"], "assigneeId": accounts.other.id})
    assert thread["canShareExcerpt"] is True
    assert guidance(student, id=thread["id"]) == [{**thread, "taskId": None, "canShareExcerpt": False}]
    response = guidance(student, taskId=task["id"], expected={"status": 404, "code": "NOT_FOUND"})
    expect_clipped(response, thread["id"], thread["question"], task["id"])
    guidance(successor, expected={"status": 404, "code": "NOT_FOUND"}, id=thread["id"])
    student.request("GET", path + "/discussion", status=404, code="NOT_FOUND")
    assert successor.request("GET", path + "/discussion") == {"canPost": True, "items": [discussion]}
    posted = post_discussion(successor, path + "/discussion", kind="comment", body="R09 新执行人的公开接续")
    assert posted["author"]["id"] == accounts.other.id
    expect_clipped(successor.request("GET", "notifications"), thread["id"], thread["question"])


def check_membership(accounts, topic_id, task, log, files, messages, closed, journal_path, weekly):
    advisor, student, member = accounts.advisor.client, accounts.student.client, accounts.other.client
    members = f"topics/{topic_id}/members"
    task_path = f"tasks/{task['id']}"
    discussion = task_path + "/discussion"
    join = {"action": "add", "studentId": accounts.other.id}
    before = advisor.request("POST", members + "/preview", join)
    assert before["taskIds"] == [task["id"]] and before["logCount"] == 1 and before["attachmentCount"] == 2
    assert before["discussionCount"] == len(messages)
    new_post = post_discussion(student, discussion, kind="comment", body=AFTER_PREVIEW)
    advisor.request("POST", members, {**join, "scopeVersion": before["scopeVersion"], "handoffs": []},
                    status=409, code="STALE_VERSION")
    member.request("GET", discussion, status=404, code="NOT_FOUND")
    assert {person["id"] for person in advisor.request("GET", members)} == {accounts.student.id}

    refreshed = advisor.request("POST", members + "/preview", join)
    assert refreshed["scopeVersion"] != before["scopeVersion"]
    assert refreshed["discussionCount"] == before["discussionCount"] + 1
    assert refreshed["logCount"] == before["logCount"] and refreshed["attachmentCount"] == before["attachmentCount"]
    confirmed = advisor.request("POST", members, {**join, "scopeVersion": refreshed["scopeVersion"], "handoffs": []})
    assert {person["id"] for person in confirmed} == {accounts.student.id, accounts.other.id}
    actual = member.request("GET", discussion)
    assert actual == {"canPost": False, "items": [*messages, new_post]}
    assert member.request("GET", task_path)["task"]["assignee"]["id"] == accounts.student.id
    [visible_task] = member.request("GET", f"tasks?topicId={topic_id}")
    assert visible_task["id"] == task["id"] and visible_task["assignee"]["id"] != accounts.other.id
    assert member.request("GET", task_path + "/journal-links") == []
    assert member.request("GET", f"{task_path}/logs/{log['id']}/versions")[0]["blocks"] == document(TASK_LOG)
    for file_path, payload in files:
        assert raw_request(member, "GET", file_path, 200)[0] == payload
    expect_clipped(actual, QUESTION, ATTEMPTS, NEED, REPLY, FOLLOW_UP, RESOLUTION, JOURNAL_BODY,
                   JOURNAL_COMMENT, WEEKLY_GOAL, closed["id"], journal_path)
    check_denied_private_sources(member, closed, journal_path, weekly, task_id=task["id"], can_read_task=True)
    post_discussion(member, discussion, status=403, code="FORBIDDEN", kind="comment", body="只读成员越权发言")
    post_discussion(member, discussion, status=404, code="NOT_FOUND",
                    kind="excerpt_preview", source={"kind": "guidance", "id": closed["id"], "field": "question"}, body=EXCERPT)
    assert member.request("GET", discussion) == actual
    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": accounts.other.account_id})
    try:
        assert accounts.admin.request("GET", discussion) == actual
        check_denied_private_sources(accounts.admin, closed, journal_path, weekly, task_id=task["id"], can_read_task=True)
        post_discussion(accounts.admin, discussion, status=403, code="FORBIDDEN", kind="comment", body="代办只读成员越权")
    finally:
        accounts.admin.request("DELETE", "session/impersonation")

    former = create_task(advisor, accounts.other, "R09 保留退出成员署名的已结任务", topicId=topic_id)
    former_path = f"tasks/{former['id']}"
    completed = advisor.request("POST", former_path + "/status", {"version": former["version"], "status": "completed"})
    assert completed["task"]["status"] == "completed"
    assert member.request("GET", former_path)["task"]["assignee"]["id"] == accounts.other.id
    leave = {**join, "action": "remove"}
    removal = advisor.request("POST", members + "/preview", leave)
    advisor.request("POST", members, {**leave, "scopeVersion": removal["scopeVersion"], "handoffs": []})
    member.request("GET", discussion, status=404, code="NOT_FOUND")
    member.request("GET", task_path + "/journal-links", status=404, code="NOT_FOUND")
    for file_path, _ in files:
        raw_request(member, "GET", file_path, 404, code="NOT_FOUND")
    assert student.request("GET", discussion)["items"] == actual["items"]

    retained = advisor.request("GET", former_path)["task"]
    assert retained["status"] == "completed" and retained["assignee"]["id"] == accounts.other.id
    member.request("GET", former_path, status=404, code="NOT_FOUND")
    before_rejected = guidance(advisor, studentId=accounts.other.id)
    former_inbox = notice_ids(member)
    advisor.request("POST", "guidance", {
        "studentId": accounts.other.id, "taskId": former["id"], "question": "R09 不能沿历史署名关联新指导",
    }, status=404, code="NOT_FOUND")
    assert guidance(advisor, studentId=accounts.other.id) == before_rejected
    assert new_notices(member, former_inbox) == []
    independent = request_help(advisor, "R09 退出课题后仍可独立指导该学生", studentId=accounts.other.id)
    assert independent["taskId"] is None and independent["studentId"] == accounts.other.id

    current = advisor.request("POST", members + "/preview", join)
    advisor.request("POST", members, {**join, "scopeVersion": current["scopeVersion"], "handoffs": []})
    print("R09 HTTP with R08: new discussion invalidated membership preview; read-only collaborator saw history and both files; private sources stayed hidden; exit revoked old links and barred using past attribution as a guidance source", flush=True)


def prepare_browser(accounts, day, topic_id, shared_schema):
    advisor, student = accounts.advisor.client, accounts.student
    task = create_task(advisor, student, "R09 浏览器指导与协作讨论任务", topicId=topic_id)
    browser_day = day - timedelta(days=2)
    write_journal(accounts, browser_day, task, BROWSER_BODY)
    conflict = request_help(student.client, "R09 浏览器两导师同时安排复查")
    recorded_task = create_task(advisor, student, "R09 单独指导的浏览器任务")
    recorded = request_help(advisor, "R09 导师填写的单独谈话，学生不能分享", studentId=student.id,
                            taskId=recorded_task["id"])
    return {"studentId": student.id, "studentName": student.person["name"],
            "advisorName": accounts.advisor.person["name"], "day": str(browser_day),
            "reviewDay": str(day + timedelta(days=7)), "task": {"id": task["id"], "title": task["title"]},
            "body": BROWSER_BODY, "excerpt": BROWSER_EXCERPT, "journalComment": JOURNAL_COMMENT,
            "sharedMembership": shared_schema, "conflictId": conflict["id"],
            "conflictDay": str(day + timedelta(days=9)), "advisorRecordId": recorded["id"],
            "advisorRecordQuestion": recorded["question"]}


def test_r09(db, origin, accounts):
    student, advisor = accounts.student, accounts.advisor.client
    day = today_for(student)
    shared_schema = 35 in JOURNALS["migrations"](db)
    topic = advisor.request("POST", "topics", {"ownerId": student.id, "title": "R09 公开协作讨论课题"}, status=201)
    task = create_task(advisor, student, "R09 私密指导和公开讨论的关联任务", topicId=topic["id"])
    log, files = add_task_materials(accounts, task)
    journal_path = write_journal(accounts, day, task, include_link=True)
    weekly, item = create_weekly_item(student, day, task)
    assert advisor.request("GET", weekly) == [item]
    thread = start_guidance(accounts, day, task)
    following = follow_guidance(origin, accounts, thread, day)
    messages = share_excerpts(db, origin, accounts, task, journal_path, day, following)
    closed = finish_guidance(accounts, following)
    expect_clipped(student.client.request("GET", f"tasks/{task['id']}/discussion"), FOLLOW_UP, RESOLUTION, STUDENT_REPLY)
    direct_advisor_record(accounts, day, task)
    for actor in (accounts.other.client, accounts.outsider.client):
        check_denied_private_sources(actor, closed, journal_path, weekly, task_id=task["id"])
    for actor in (accounts.admin, accounts.secretary.client):
        guidance(actor, expected={"status": 403, "code": "FORBIDDEN"})
        guidance(actor, expected={"status": 404, "code": "NOT_FOUND"}, id=thread["id"])
    check_transfer(accounts, day)
    print("R09 HTTP: private request, directed and fallback notifications, concurrent review, resolution, explicit excerpts, and task-transfer clipping", flush=True)
    if shared_schema:
        check_membership(accounts, topic["id"], task, log, files, messages, closed, journal_path, weekly)
    else:
        print("R09 pre-acceptance: migration 0035 absent, R08 membership scenarios will run on the integrated version", flush=True)
    return prepare_browser(accounts, day, topic["id"], shared_schema)
