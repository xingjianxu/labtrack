"""Verify meeting decisions and downstream task behavior in one isolated lease."""

from concurrent.futures import ThreadPoolExecutor
from copy import copy
from datetime import date, timedelta
import json
import os
from pathlib import Path
import runpy
from threading import Barrier
from types import SimpleNamespace
from uuid import uuid4

from host_db import query


TOOLS = Path(__file__).resolve().parents[2]
R16 = runpy.run_path(str(Path(__file__).with_name("r16.py")))
MEETINGS = R16["MEETINGS"]
R03 = runpy.run_path(str(Path(__file__).with_name("r03.py")))
R08 = runpy.run_path(str(Path(__file__).with_name("r08.py")))
EXPECTED_MIGRATION = 44

file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
for purpose in ("student_material", "advisor_reference"):
    file_policies[f"task.{purpose}"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)

FORBIDDEN = {"status": 403, "code": "FORBIDDEN"}
INVALID = {"status": 422, "code": "INVALID_FIELDS"}
MISSING = {"status": 404, "code": "NOT_FOUND"}

TASK_TITLE = "R18 核验样本复测"
TASK_DESCRIPTION = "R18 原要求：复测两个留存样本"
TASK_RESULT = "R18 原交付：样本对照表"
PRIVATE_QUESTION = "R18 私密指导：未公开的样本记录"
PRIVATE_NOTE = "R18 私下谈话：会后另行核对原数据"
PUBLIC_QUESTION = "R18 公开提问：本次用了哪类对照？"
PUBLIC_ANSWER = "R18 公开回答：使用同批对照。"
PUBLIC_MINUTES = "R18 本场公开纪要"


def record(actor, report, request, **expected):
    return actor.request("POST", decisions_path(report), request, **(expected or {"status": 201}))


def decisions_path(report):
    return R16["presentation_path"](report) + "/decisions"


def decision_history(actor, report):
    return actor.request("GET", decisions_path(report))


def new_task(title, **fields):
    return {"requestId": str(uuid4()), "decision": "assign", "newTask": {"title": title, **fields}}


def existing(task, decision, **fields):
    return {"requestId": str(uuid4()), "decision": decision,
            "taskId": task["task"]["id"], **fields}


def notices(actor, task_id):
    return [item for item in actor.request("GET", "notifications")["items"]
            if item["source"] == {"kind": "task", "id": task_id}]


def expect_clipped(payload, *private_markers):
    serialized = json.dumps(payload, ensure_ascii=False)
    for marker in private_markers:
        assert marker not in serialized, f"unexpected disclosure of {marker!r}"


def concurrent_records(origin, actor, report, request, **expected):
    start = Barrier(2, timeout=5)

    def submit():
        independent = MEETINGS["Client"](origin)
        for cookie in actor.cookies:
            independent.cookies.set_cookie(copy(cookie))
        start.wait()
        response = record(independent, report, request, **expected)
        return independent.status, response

    with ThreadPoolExecutor(max_workers=2) as pool:
        left, right = pool.submit(submit), pool.submit(submit)
        return [left.result(), right.result()]


def check_concurrent_assignment(db, origin, accounts, report, due):
    advisor, student = accounts.advisor.client, accounts.student.client
    request = new_task(TASK_TITLE, description=TASK_DESCRIPTION,
                       expectedOutcome=TASK_RESULT, dueDate=due, priority="high")
    race = concurrent_records(origin, advisor, report, request, status=(200, 201))
    assert sorted(status for status, _ in race) == [200, 201], race
    [first, second] = [row for _, row in sorted(race, key=lambda result: -result[0])]
    assert second == first == record(advisor, report, request, status=200)
    assert first["decision"] == "assign" and first["recordedAt"]
    assert decision_history(advisor, report) == [first]
    assert decision_history(student, report) == [first]

    task_id = first["taskId"]
    [created] = [task for task in student.request("GET", "tasks") if task["title"] == TASK_TITLE]
    assert created["id"] == task_id and created["assignee"]["id"] == accounts.student.id
    assert created["confirmation"] == "confirmed" and created["dueDate"] == due
    assert created["topicId"] is None and created["priority"] == "high"
    assert first["then"] == {
        "title": TASK_TITLE, "description": TASK_DESCRIPTION, "expectedOutcome": TASK_RESULT,
        "assignee": {"id": accounts.student.id, "name": accounts.student.person["name"]}, "dueDate": due,
    }
    detail = student.request("GET", f"tasks/{task_id}")
    assert [item["kind"] for item in detail["timeline"]] == ["created"]
    [student_notice] = notices(student, task_id)
    [peer_notice] = notices(accounts.peer.client, task_id)
    assert peer_notice["id"] != student_notice["id"]
    assert student_notice["readAt"] is None and not notices(accounts.other.client, task_id)
    assert not notices(accounts.admin, task_id)
    assert query(db, f"SELECT count(*) FROM labtrack.notification WHERE source_id='{task_id}'") == "2"

    conflicting = {**request, "newTask": {**request["newTask"], "title": "R18 重试篡改标题"}}
    record(advisor, report, conflicting, status=409, code="MEETING_DECISION_REQUEST_REUSED")
    assert decision_history(advisor, report) == [first]
    assert student.request("GET", f"tasks/{task_id}") == detail
    assert notices(student, task_id) == [student_notice]
    assert query(db, f"SELECT count(*) FROM labtrack.task WHERE title='R18 重试篡改标题'") == "0"
    return request, first, detail, student_notice


def check_no_change(accounts, report, command, recorded, current_task):
    advisor, student = accounts.advisor.client, accounts.student.client
    history = decision_history(advisor, report)
    before = notices(student, current_task["task"]["id"])
    assert record(advisor, report, command, status=200) == recorded
    duplicate = {**command, "requestId": str(uuid4()), "version": current_task["task"]["version"]}
    record(advisor, report, duplicate, status=409, code="MEETING_DECISION_NO_CHANGE")
    assert decision_history(advisor, report) == history
    assert notices(student, current_task["task"]["id"]) == before
    assert R03["detail"](advisor, current_task) == current_task


def check_review_actions(origin, accounts, report, due):
    advisor, student = accounts.advisor.client, accounts.student.client
    task = R03["create"](student, "R18 先确认再复查验收", dueDate=due)
    assert task["task"]["confirmation"] == "pending"
    submitted = R03["status"](student, task, "pending_review")
    [original] = submitted["submissions"]
    assert original["dueAtSubmission"] == due and original["acceptedAt"] is None

    accept = existing(submitted, "accept", version=submitted["task"]["version"])
    record(advisor, report, accept, status=409, code="TASK_CONFIRMATION_REQUIRED")
    assert R03["detail"](student, submitted) == submitted

    stale = existing(submitted, "confirm", version=submitted["task"]["version"] - 1)
    before = decision_history(advisor, report)
    record(advisor, report, stale, status=409, code="STALE_VERSION")
    assert decision_history(advisor, report) == before

    confirm = existing(submitted, "confirm", version=submitted["task"]["version"])
    confirm_row = record(advisor, report, confirm)
    confirmed = R03["detail"](student, submitted)
    assert confirm_row["current"]["confirmation"] == "confirmed"
    assert confirm_row["current"]["status"] == "pending_review"
    assert confirmed["timeline"][-1]["kind"] == "confirmed"
    assert confirmed["submissions"] == [original]
    assert confirmed["task"]["completedAt"] is None

    returned = existing(confirmed, "return", version=confirmed["task"]["version"],
                        note="R18 请补齐对照组")
    return_row = record(advisor, report, returned)
    returned_task = R03["detail"](advisor, submitted)
    assert return_row["current"]["status"] == "returned" and return_row["note"] == returned["note"]
    assert returned_task["timeline"][-1]["afterStatus"] == "returned"
    assert returned_task["submissions"] == [original]
    expect_clipped(returned_task["timeline"], returned["note"])
    check_no_change(accounts, report, returned, return_row, returned_task)

    resubmitted = R03["status"](student, returned_task, "pending_review")
    acceptance = existing(resubmitted, "accept", version=resubmitted["task"]["version"])
    accepted = record(advisor, report, acceptance)
    completed = R03["detail"](advisor, submitted)
    before_accept, last = resubmitted["submissions"]
    assert before_accept == original and accepted["current"]["status"] == "completed"
    assert completed["submissions"] == [original, {**last, "acceptedAt": completed["task"]["completedAt"]}]
    assert completed["timeline"][-1]["kind"] == "status_changed"
    assert completed["timeline"][-1]["id"] != confirmed["timeline"][-1]["id"]
    assert completed["timeline"][-1]["actor"]["id"] == accounts.advisor.id
    assert completed["timeline"][-1]["afterStatus"] == "completed"
    check_no_change(accounts, report, acceptance, accepted, completed)

    combined_task = R03["status"](student, R03["create"](student, "R18 合并确认与验收"), "pending_review")
    combined = existing(combined_task, "confirm_and_accept", version=combined_task["task"]["version"])
    before = len(notices(student, combined["taskId"]))
    race = concurrent_records(origin, advisor, report, combined, status=(200, 201))
    assert sorted(status for status, _ in race) == [200, 201] and race[0][1] == race[1][1]
    detail = R03["detail"](student, combined_task)
    assert [event["kind"] for event in detail["timeline"]] == [
        "created", "status_changed", "confirmed", "status_changed",
    ]
    confirmed_event, accepted_event = detail["timeline"][-2:]
    assert confirmed_event["id"] != accepted_event["id"]
    assert confirmed_event["afterStatus"] == "pending_review" and accepted_event["afterStatus"] == "completed"
    [submission] = detail["submissions"]
    assert submission["acceptedAt"] == detail["task"]["completedAt"]
    assert len(notices(student, combined["taskId"])) == before + 1
    assert len([row for row in decision_history(advisor, report) if row["taskId"] == combined["taskId"]]) == 1

    audit_rows = [row for row in decision_history(advisor, report) if row["taskId"] == confirm["taskId"]]
    assert {row["id"]: row["decision"] for row in audit_rows} == {
        confirm_row["id"]: "confirm", return_row["id"]: "return", accepted["id"]: "accept",
    }
    assert all(row["current"]["status"] == "completed" for row in audit_rows)


def check_permissions(accounts, report, next_report, literature, empty, command, original, task):
    advisor, student = accounts.advisor.client, accounts.student.client
    outsider, admin = accounts.other.client, accounts.admin
    path = R16["presentation_path"](report)
    recap_path = R16["presentation_path"](next_report) + "/research-recap"
    public = outsider.request("GET", path)
    assert public["qaItems"]
    assert "edit_material" in admin.request("GET", path)["actions"]  # Meeting maintenance is available to a pure admin.
    for actor in (outsider, admin, accounts.secretary.client):
        actor.request("GET", decisions_path(report), **FORBIDDEN)
        actor.request("GET", recap_path, **FORBIDDEN)
        assert actor.request("POST", decisions_path(report), command, **FORBIDDEN)["message"]
    record(student, report, command, **FORBIDDEN)
    admin.request("POST", "session/impersonation", {"targetAccountId": accounts.student.account_id})
    try:
        assert decision_history(admin, report) == [original]
        record(admin, report, command, **FORBIDDEN)
    finally:
        admin.request("DELETE", "session/impersonation")
    admin.request("POST", "session/impersonation", {"targetAccountId": accounts.advisor.account_id})
    try:
        assert decision_history(admin, report) == [original]
        assert record(admin, report, command, status=200) == original
    finally:
        admin.request("DELETE", "session/impersonation")

    record(advisor, report, {**command, "requestId": str(uuid4()), "taskId": original["taskId"]}, **INVALID)
    record(advisor, report, {"requestId": str(uuid4()), "decision": "link"}, **INVALID)
    record(advisor, report, existing(task, "confirm"), **INVALID)
    record(advisor, report, existing(task, "link") | {"taskId": str(uuid4())}, **MISSING)
    other_task = R03["create"](outsider, "R18 其他学生的安排")
    record(advisor, report, existing(other_task, "link"), status=409, code="MEETING_TASK_ASSIGNEE_MISMATCH")
    record(advisor, literature, new_task("R18 文献场无权交办"), **MISSING)
    for ineligible in (empty, next_report):
        record(advisor, ineligible, new_task("R18 无权记入的交办"), status=409, code="MEETING_WORK_REQUIRED")
    overreach = new_task("R18 尝试替换汇报执行人", assigneeId=accounts.other.id)
    record(advisor, report, overreach, **INVALID)
    assert decision_history(advisor, report) == [original]


def check_follow_up(accounts, report, task, review_on):
    advisor, student, outside = accounts.advisor.client, accounts.student.client, accounts.other.client
    guidance = student.request("POST", "guidance", {"question": PRIVATE_QUESTION}, status=201)
    wrong_source = outside.request("POST", "guidance", {"question": "R18 其他学生的私下求助"}, status=201)
    request = existing(task, "follow_up", note=PRIVATE_NOTE, reviewOn=review_on, guidanceId=guidance["id"])
    record(advisor, report, {**request, "guidanceId": wrong_source["id"]}, **MISSING)
    follow_up = request
    before_ids = {item["id"] for item in notices(student, request["taskId"])}
    row = record(advisor, report, follow_up)
    assert row["decision"] == "follow_up" and row["note"] == PRIVATE_NOTE
    assert row["reviewOn"] == review_on and row["guidanceId"] == guidance["id"]
    assert record(advisor, report, follow_up, status=200) == row
    [follow_up_notice] = [item for item in notices(student, request["taskId"]) if item["id"] not in before_ids]
    assert follow_up_notice["readAt"] is None
    expect_clipped(follow_up_notice, PRIVATE_NOTE, PRIVATE_QUESTION, guidance["id"])
    assert [hit for hit in decision_history(student, report) if hit["id"] == row["id"]] == [row]
    lookup = f"guidance?id={guidance['id']}"
    assert student.request("GET", lookup) == [guidance]
    expect_clipped(outside.request("GET", lookup, **MISSING), PRIVATE_QUESTION, guidance["id"])
    expect_clipped(row, PRIVATE_QUESTION)
    return row, guidance


def task_materials(accounts, task):
    student, advisor = accounts.student.client, accounts.advisor.client
    started = R03["status"](student, task, "in_progress")
    for actor, purpose, tag in ((student, "student_material", "student"), (advisor, "advisor_reference", "advisor")):
        label = f"r18-private-{tag}"
        pdf = MEETINGS["make_pdf"](label)
        uploaded, _ = MEETINGS["raw_request"](
            actor, "POST", f"/api/file-owners/task/{task['task']['id']}/{purpose}/files?filename={label}.pdf",
            201, pdf,
        )
        url = f"/api/files/{json.loads(uploaded)['id']}"
        assert MEETINGS["raw_request"](student, "GET", url, 200)[0] == pdf
        yield url, pdf
    assert started["task"]["status"] == "in_progress"


def check_change_and_transfer(accounts, report, next_report, command, original, task, first_notice, new_due, guidance):
    advisor, student, outsider = accounts.advisor.client, accounts.student.client, accounts.other.client
    files = list(task_materials(accounts, task))
    old_due = original["then"]["dueDate"]
    task_path = R03["path"](task)
    latest = R03["detail"](student, task)
    request = existing(task, "adjust_due_date", version=latest["task"]["version"],
                       note="R18 按复测结果调整期限", dueDate=new_due)
    changed = record(advisor, report, request)
    assert changed["then"]["dueDate"] == changed["current"]["dueDate"] == new_due
    detail = R03["detail"](advisor, task)
    check_no_change(accounts, report, request, changed, detail)
    assert detail["task"]["originalDueDate"] == old_due and detail["task"]["dueDate"] == new_due
    assert detail["timeline"][-1]["kind"] == "updated"

    def next_decision(actor):
        recap = R16["recap"](actor, next_report)
        assert recap["previousWorkId"] == report["presentationId"], recap
        [row] = [row for row in recap["previousDecisions"] if row["id"] == original["id"]]
        assert row["then"] == original["then"]
        assert row["current"]["dueDate"] == new_due
        narrowed_from = str(date.fromisoformat(report["date"]) + timedelta(days=1))
        narrowed = R16["recap"](actor, next_report, **{"from": narrowed_from, "to": recap["to"]})
        assert narrowed["from"] == narrowed_from and narrowed["to"] == recap["to"]
        assert narrowed["previousWorkId"] == report["presentationId"]
        assert narrowed["previousDecisions"] == recap["previousDecisions"]
        return row

    assert next_decision(student)["current"]["assignee"]["id"] == accounts.student.id
    assert next_decision(advisor)["current"]["assignee"]["id"] == accounts.student.id
    moved = advisor.request("POST", task_path + "/reassign", {
        "version": detail["task"]["version"], "assigneeId": accounts.other.id,
    })
    assert moved["task"]["assignee"]["id"] == accounts.other.id and moved["task"]["dueDate"] == new_due
    assert next_decision(advisor)["current"]["assignee"]["id"] == accounts.other.id
    assert next_decision(advisor)["then"]["assignee"]["id"] == accounts.student.id
    retried = record(advisor, report, command, status=200)
    assert retried["id"] == original["id"] and retried["then"] == original["then"]
    assert retried["current"] == next_decision(advisor)["current"]
    for url, pdf in files:
        MEETINGS["raw_request"](student, "GET", url, 404, code="NOT_FOUND")
        assert MEETINGS["raw_request"](outsider, "GET", url, 200)[0] == pdf
    student.request("GET", task_path, **MISSING)
    [old_notice] = [row for row in student.request("GET", "notifications")["items"] if row["id"] == first_notice["id"]]
    assert old_notice["source"] is None
    for rows in (decision_history(student, report), R16["recap"](student, next_report)["previousDecisions"]):
        expect_clipped(rows, original["id"], original["taskId"], TASK_TITLE, TASK_DESCRIPTION, TASK_RESULT,
                       PRIVATE_NOTE, guidance["id"], *(url for url, _ in files))


def check_retained_decision(accounts, today, report, next_report, literature):
    advisor, student = accounts.advisor.client, accounts.student.client
    retained = R16["presentation"](
        accounts, accounts.student, today - timedelta(days=1), "work", "R18 材料撤空后的决定",
        body="R18 即将撤空的唯一汇报材料",
    )
    literature_path = R16["presentation_path"](literature)
    version = advisor.request("GET", literature_path)["score"]["version"]
    advisor.request("PUT", literature_path + "/score", {"scoreVersion": version, "score": 5})
    recorded = record(advisor, retained, new_task("R18 撤空后仍保留的安排"))

    def student_stats():
        [member] = [member for member in advisor.request("GET", "meeting-stats")["members"]
                    if member["personId"] == accounts.student.id]
        return member

    before = student_stats()
    [visible] = [row for row in before["presentations"] if row["id"] == literature["presentationId"]]
    assert visible["kind"] == "literature" and visible["score"] == 5
    initial = R16["recap"](student, next_report)
    assert initial["previousWorkId"] == retained["presentationId"]
    assert initial["previousDecisions"] == [recorded]

    removed = R16["save_body"](student, retained["presentationId"], [])
    assert not removed["hasEffectiveMaterial"]
    record(advisor, retained, new_task("R18 材料撤空后无法新增的安排"),
           status=409, code="MEETING_WORK_REQUIRED")
    meeting = f"meetings/{retained['meetingId']}"
    advisor.request("DELETE", meeting + f"/presentations/{retained['presentationId']}",
                    status=409, code="PRESENTATION_NOT_EMPTY")
    locked = advisor.request("GET", meeting)
    [scheduled] = locked["presentations"]
    assert "delete_presentation" not in scheduled["actions"] and "delete_meeting" not in locked["actions"]
    advisor.request("DELETE", f"{meeting}?version={locked['version']}", status=409, code="MEETING_NOT_EMPTY")
    assert decision_history(student, retained) == [recorded]
    assert student.request("GET", f"tasks/{recorded['taskId']}")["task"]["title"] == recorded["then"]["title"]
    after = student_stats()
    assert after["effectiveCount"] == before["effectiveCount"] - 1
    assert after["presentations"] == [row for row in before["presentations"] if row["id"] != retained["presentationId"]]
    recap = R16["recap"](student, next_report)
    assert recap["previousWorkId"] == report["presentationId"]
    assert recorded["id"] not in {row["id"] for row in recap["previousDecisions"]}


def check_ineligible_presenter(origin, accounts, today):
    admin, advisor = accounts.admin, accounts.advisor.client
    person = MEETINGS["identity"]["create"](admin, "R18 已停用汇报学生", "student")
    actor, account_id = MEETINGS["setup_account"](
        admin, origin, person["id"], person["version"], "r18-disabled@example.test", complete_student=True,
    )
    member = SimpleNamespace(id=person["id"], client=actor)
    report = R16["presentation"](accounts, member, today - timedelta(days=1), "work", "R18 账号停用前的工作汇报",
                                 body="R18 账号停用前有效的正文")
    version = admin.request("GET", f"people/{member.id}")["account"]["version"]
    admin.request("PUT", f"admin/accounts/{account_id}/status", {"enabled": False, "version": version})
    record(advisor, report, new_task("R18 停用后不能交办"), status=422, code="ASSIGNEE_INELIGIBLE")
    assert decision_history(advisor, report) == []


def check_departed_topic_member(accounts, today, due, new_due, review_on):
    advisor, member = accounts.advisor.client, accounts.other
    student = member.client
    topic = R08["create_topic"](advisor, accounts.student, "R18 退出合作范围的课题")
    R08["change_members"](advisor, topic, "add", member)
    presentation = R16["presentation"]
    report = presentation(accounts, member, today - timedelta(days=4), "work", "R18 退出课题前的工作汇报",
                          body="R18 仍有效的协作汇报正文")
    next_report = presentation(accounts, member, today + timedelta(days=7), "work", "R18 退出课题后复查")
    active = R03["create"](
        advisor, "R18 已退出范围的历史交付", assigneeId=member.id, topicId=topic["id"],
        description="R18 已退出范围的原始要求", dueDate=due,
    )
    submitted = R03["status"](student, active, "pending_review")
    task = R03["status"](advisor, submitted, "completed")
    task_id = task["task"]["id"]
    attachment = R08["upload"](advisor, task["task"], "advisor_reference", "r18-revoked-topic-file")
    link = existing(task, "link")
    recorded = record(advisor, report, link)
    assert decision_history(student, report) == [recorded]
    assert R16["recap"](student, next_report)["previousDecisions"] == [recorded]
    R08["assert_download"](student, attachment)
    prior_notices = notices(student, task_id)
    assert any(notice["message"] == "有新的组会安排" for notice in prior_notices)

    control = R03["status"](advisor, R03["create"](
        advisor, "R18 普通任务入口行为对照", assigneeId=member.id, topicId=topic["id"],
    ), "completed")
    task = R03["detail"](advisor, task)
    R08["change_members"](advisor, topic, "remove", member)
    assert R03["detail"](advisor, task) == task
    assert task["task"]["assignee"]["id"] == member.id and task["task"]["status"] == "completed"
    student.request("GET", R03["path"](task), **MISSING)
    MEETINGS["raw_request"](student, "GET", attachment.url, 404, code="NOT_FOUND")
    assert decision_history(student, report) == []
    recap = R16["recap"](student, next_report)
    assert recap["previousWorkId"] == report["presentationId"] and recap["previousDecisions"] == []
    expect_clipped(recap, recorded["id"], task_id, task["task"]["title"], task["task"]["description"])
    prior_ids = {notice["id"] for notice in prior_notices}
    inbox = student.request("GET", "notifications")
    revoked = [notice for notice in inbox["items"] if notice["id"] in prior_ids]
    assert len(revoked) == len(prior_ids) and all(notice["source"] is None for notice in revoked)

    assert record(advisor, report, link, status=200) == recorded
    direct = R03["status"](advisor, control, "returned")
    assert direct["task"]["status"] == "returned" and direct["task"]["assignee"]["id"] == member.id
    student.request("GET", R03["path"](control), **MISSING)
    inbox = student.request("GET", "notifications")
    attempts = (
        existing(task, "link"),
        existing(task, "follow_up", reviewOn=review_on, note="R18 不可新增的跟进"),
        existing(task, "adjust_due_date", version=task["task"]["version"], dueDate=new_due),
        existing(task, "return", version=task["task"]["version"]),
    )
    for request in attempts:
        record(advisor, report, request, status=409, code="MEETING_TASK_ASSIGNEE_MISMATCH")
        assert decision_history(advisor, report) == [recorded]
        assert R03["detail"](advisor, task) == task
        assert student.request("GET", "notifications") == inbox


def test_r18(db, origin, accounts):
    advisor, student, other = accounts.advisor.client, accounts.student.client, accounts.other.client
    today = date.fromisoformat(student.request("GET", "journals")["today"])
    due, new_due, review_on = (str(today + timedelta(days=days)) for days in (8, 15, 22))
    present = R16["presentation"]
    report = present(accounts, accounts.student, today - timedelta(days=4), "work", "R18 原工作汇报",
                     body="R18 原汇报工作正文", attendees=(accounts.other.id,))
    literature = present(accounts, accounts.student, today - timedelta(days=3), "literature",
                         "R18 居中的文献汇报", body="R18 文献汇报正文")
    empty = present(accounts, accounts.student, today - timedelta(days=2), "work", "R18 中间空排期")
    next_report = present(accounts, accounts.student, today + timedelta(days=7), "work", "R18 下次工作汇报",
                          body="R18 下次汇报正文")
    presentation_path = R16["presentation_path"](report)
    meeting_path = f"meetings/{report['meetingId']}"
    student.request("POST", presentation_path + "/qa", {"question": PUBLIC_QUESTION, "answer": PUBLIC_ANSWER}, status=201)
    before_minutes = advisor.request("GET", meeting_path)["minutesVersion"]
    advisor.request("PUT", meeting_path + "/minutes", {
        "minutesVersion": before_minutes, "blocks": R16["paragraph"](PUBLIC_MINUTES),
    })
    public_presentation = other.request("GET", presentation_path)
    public_meeting = other.request("GET", meeting_path)

    command, original, task, notice = check_concurrent_assignment(db, origin, accounts, report, due)
    check_permissions(accounts, report, next_report, literature, empty, command, original, task)
    check_review_actions(origin, accounts, report, due)

    task_before_link = R03["detail"](student, task)
    link = existing(task_before_link, "link")
    admin = accounts.admin
    real_id = admin.request("GET", "session")["real"]["accountId"]
    admin.request("POST", "session/impersonation", {"targetAccountId": accounts.advisor.account_id})
    try:
        linked = record(admin, report, link)
    finally:
        admin.request("DELETE", "session/impersonation")
    assert linked["taskId"] == original["taskId"] and linked["id"] != original["id"]
    assert record(advisor, report, link, status=200) == linked
    assert R03["detail"](student, task) == task_before_link
    [link_notice, earlier_notice] = notices(student, task["task"]["id"])
    assert link_notice["id"] != notice["id"] and earlier_notice == notice
    assert query(db, f"""
        SELECT real_account_id::text || ':' || effective_account_id::text
        FROM labtrack.audit_event WHERE target_id='{linked["id"]}' AND action='meeting_decision.record'
    """) == f"{real_id}:{accounts.advisor.account_id}"
    follow_up, guidance = check_follow_up(accounts, report, task, review_on)
    assert follow_up in R16["recap"](student, next_report)["previousDecisions"]

    topic = advisor.request("POST", "topics", {
        "ownerId": accounts.student.id, "title": "R18 当前汇报学生的课题",
    }, status=201)
    other_topic = advisor.request("POST", "topics", {
        "ownerId": accounts.other.id, "title": "R18 其他学生的课题",
    }, status=201)
    record(advisor, report, new_task("R18 错误课题归属", topicId=other_topic["id"]), **FORBIDDEN)
    grouped = record(advisor, report, new_task("R18 课题内交办", topicId=topic["id"]))
    grouped_task = student.request("GET", f"tasks/{grouped['taskId']}")["task"]
    assert grouped_task["topicId"] == topic["id"] and grouped_task["assignee"]["id"] == accounts.student.id
    assert query(db, "SELECT count(*) FROM labtrack.task WHERE title='R18 错误课题归属'") == "0"

    check_change_and_transfer(accounts, report, next_report, command, original, task, notice, new_due, guidance)
    assert other.request("GET", presentation_path) == public_presentation
    assert other.request("GET", meeting_path) == public_meeting
    expect_clipped([public_presentation, public_meeting], PRIVATE_QUESTION, PRIVATE_NOTE, guidance["id"],
                   TASK_TITLE, TASK_DESCRIPTION, TASK_RESULT, original["taskId"])
    check_retained_decision(accounts, today, report, next_report, literature)
    check_ineligible_presenter(origin, accounts, today)
    check_departed_topic_member(accounts, today, due, new_due, review_on)

    browser_report = present(accounts, accounts.student, today - timedelta(days=1), "work", "R18 浏览器工作汇报",
                             body="R18 浏览器本次汇报正文", attendees=(accounts.other.id,))
    browser_next = present(accounts, accounts.student, today + timedelta(days=4), "work", "R18 浏览器下次工作汇报")
    student.request("POST", R16["presentation_path"](browser_report) + "/qa", {
        "question": PUBLIC_QUESTION, "answer": PUBLIC_ANSWER,
    }, status=201)
    pending_title = "R18 浏览器同名待确认任务"
    pending = R03["create"](student, pending_title)
    sibling = R03["create"](student, pending_title)
    record(advisor, report, existing(pending, "link"))
    question = "R18 浏览器同题私人指导"
    intended_guidance = student.request("POST", "guidance", {"question": question}, status=201)
    sibling_guidance = student.request("POST", "guidance", {"question": question}, status=201)
    print("R18 HTTP: concurrent create and review, one delivery per recipient, timeline and submission history, "
          "links and private follow-up, topic scope, current and original deadlines, reassignment clipping", flush=True)
    return {
        "report": browser_report, "nextReport": browser_next, "oldDue": due, "newDue": new_due,
        "pendingTitle": pending_title, "pendingId": pending["task"]["id"], "siblingId": sibling["task"]["id"],
        "guidanceQuestion": question, "guidanceId": intended_guidance["id"], "siblingGuidanceId": sibling_guidance["id"],
        "assignedTitle": "R18 浏览器现场交办",
    }
