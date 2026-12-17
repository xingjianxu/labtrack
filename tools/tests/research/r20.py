"""Rehearse release acceptance against a fresh database and the current build."""

from base64 import b64encode
from datetime import date, datetime, timedelta
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
from time import monotonic, sleep

from host_db import query


def suite(card):
    return runpy.run_path(str(Path(__file__).with_name(f"{card}.py")))


TOPICS = suite("r02")
PLANS = suite("r06")
MEMBERS = suite("r08")
SCOPE = suite("r10")
REVIEWS = suite("r13")
ALERTS = suite("r15")
INBOX = suite("r17")
MEETING = suite("r18")
SUBMISSIONS = MEETING["R03"]
RECAP = MEETING["R16"]
REPORTS = REVIEWS["REPORTS"]
document = MEMBERS["document"]
seed = MEMBERS["seed"]
EXPECTED_MIGRATION = 44
MISSING = MEMBERS["MISSING"]
FORBIDDEN = MEMBERS["FORBIDDEN"]

# Some imported suites configure a narrower policy. Set the two release fixtures' policies
# after loading the helpers and before tools/test-research starts the leased server.
policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
for purpose in ("student_material", "advisor_reference"):
    policies[f"task.{purpose}"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(policies)

MAIN_OLD = "显微成像校准的原定题目"
MAIN_NEW = "显微成像与对照校准"
LONG_TITLE = "显微成像跨周对照"
LONG_LOG = "跨周任务原始记录：保存第一轮对照样本"
PROPOSAL_TITLE = "新批次成像校验提议"
INDEPENDENT_TITLE = "独立复测第二批样本"
COLLAB_TITLE = "成像与复测协作课题"
COMPLETE_TITLE = "加入前已验收的标定任务"
ONGOING_TITLE = "加入后派发的复核任务"
NEW_LOGS = ("首次保存复核原始读数", "复核结束，修正两组误差")
PRIVATE_LOG = "仅日志作者和导师可读的显微原始记录"
PRIVATE_COMMENT = "导师的私人日志留言与样本编号"
PRIVATE_REPORT = "第一周周报私有摘要与安排"
EARLY_RESULT = "第一轮成像与对照相符"
LATER_RESULT = "第二轮误差已校正，需要复查归属"
OTHER_RESULT = "协作课题的独立结论仍有效"
CORRECTION = "经复查第二轮估计误用了参考组"
NO_RANKING = {"score", "scores", "rank", "ranking", "completionRate", "taskPoints", "overallScore"}


def report_url(member, week):
    return REVIEWS["report_path"](member, week)


def task_url(task):
    return MEMBERS["task_path"](task)


def history_url(task, log):
    return MEMBERS["log_path"](task, log) + "/versions"


def file_fixture(file):
    return {"url": file.url, "filename": file.filename, "sha256": sha256(file.payload).hexdigest()}


def assert_no_ranking(value):
    if isinstance(value, dict):
        assert NO_RANKING.isdisjoint(value), NO_RANKING.intersection(value)
        for item in value.values():
            assert_no_ranking(item)
    elif isinstance(value, list):
        for item in value:
            assert_no_ranking(item)


def assert_board_unique(page):
    ids = [row["studentId"] for row in page["rows"]]
    assert len(ids) == len(set(ids))
    for row in page["rows"]:
        items = [(item["kind"], item["id"]) for item in row["todos"]]
        assert len(items) == len(set(items)), row["studentId"]
    assert_no_ranking(page)
    return {row["studentId"]: row for row in page["rows"]}


def prepare_calendar(db, accounts, today):
    current = REPORTS["week_of"](today)
    weeks = [current - timedelta(days=days) for days in (21, 14, 7)]
    start = weeks[0] - timedelta(days=7)
    query(db, f"UPDATE labtrack.weekly_report_settings SET enabled_at = '{start} 12:00:00+08'")
    for member in (accounts.student, accounts.other, accounts.third):
        REPORTS["earlier_membership"](db, member, start)
        TOPICS["assign"](accounts.admin, member, accounts.advisor)
    return weeks, start


def weekly_work_without_meetings(db, accounts, today):
    advisor, owner, other, missing = accounts.advisor.client, accounts.student, accounts.other, accounts.third
    student = owner.client
    weeks, start = prepare_calendar(db, accounts, today)
    old, middle, recent = weeks
    assert advisor.request("GET", "meetings") == []
    TOPICS["set_title"](advisor, owner, MAIN_OLD)
    main = TOPICS["main_topic"](owner, MAIN_OLD)
    shared = advisor.request("POST", "topics", {
        "ownerId": owner.id, "title": COLLAB_TITLE, "goal": "分工复核成像和重复测量",
        "expected": "两类复核结果与下一批工作建议",
    }, status=201)
    for topic in (main, shared):
        REPORTS["backdate_topic"](db, topic, start)
    ALERTS["main_start"](db, main, start)

    due = (today + timedelta(days=3)).isoformat()
    long = REPORTS["create_task"](advisor, owner, LONG_TITLE, topicId=main["id"], dueDate=due)
    MEMBERS["transition"](student, long, "in_progress")
    long_log = MEMBERS["add_log"](student, long, document(LONG_LOG))
    REPORTS["backdate_task"](db, long, f"{old + timedelta(days=2)} 10:00:00+08")
    long_before = MEMBERS["task_details"](student, long)
    goals = ["校准原始图像", "复核两种光源", "对照归档"]
    first = REPORTS["create_plan"](student, old, long, goal=goals[0])
    second = PLANS["carry"](student, first, goal=goals[1], reason="需继续下一批校验")
    third = PLANS["carry"](student, second, goal=goals[2], reason="第二批仍待归档")
    chain = [first, second, third]
    for index, (week, item) in enumerate(zip(weeks, chain, strict=True)):
        [shown] = [row for row in REPORTS["plan_list"](student, week) if row["taskId"] == long["id"]]
        assert shown["id"] == item["id"] and shown["goal"] == goals[index]
        assert shown["previousId"] == (chain[index - 1]["id"] if index else None)
        assert shown["nextId"] == (chain[index + 1]["id"] if index < 2 else None)
        for member in (other, missing):
            plan = REPORTS["create_plan"](member.client, week, goal=f"第 {index + 1} 周复核待办")
            assert plan in REPORTS["plan_list"](member.client, week)
            assert member.client.request("GET", report_url(member, week))["state"] == "draft"
    assert MEMBERS["task_details"](student, long) == long_before
    assert [task["id"] for task in student.request("GET", "tasks")] == [long["id"]]

    original = REVIEWS["submit_report"](owner, old, summary=PRIVATE_REPORT, progress=[
        {"conclusion": EARLY_RESULT, "sourceId": long_log["id"], "taskId": long["id"]},
    ])
    assert LONG_LOG in {row["summary"] for row in REPORTS["task_records"](original, long)}
    assert original["progress"][0]["topicId"] == main["id"]
    REVIEWS["submit_report"](owner, middle)
    latest = REVIEWS["submit_report"](owner, recent, progress=[
        {"conclusion": LATER_RESULT, "topicId": main["id"]},
        {"conclusion": OTHER_RESULT, "topicId": shared["id"]},
    ])
    for index in range(14):
        day = middle + timedelta(days=index)
        path = REPORTS["write_journal"](accounts, other, day, f"第 {index + 1} 次采集仍待人工比对", [])
        assert other.client.request("GET", path)["filled"]
    for week in (old, middle):
        REVIEWS["submit_report"](other, week)
    pending = ALERTS["active_alerts"](ALERTS["fetch_alerts"](advisor, other))
    assert set(pending) == {("student", "missing_report"), ("student", "verify_progress")}
    ALERTS["assert_weeks"](pending["student", "verify_progress"], middle, recent, submitted=(True, False))
    late = REVIEWS["submit_report"](other, recent)
    [alert] = ALERTS["active_alerts"](ALERTS["fetch_alerts"](advisor, other)).values()
    assert alert["reason"] == "no_progress"
    ALERTS["assert_weeks"](alert, middle, recent)
    assert alert["evidence"][1]["reportVersion"] == late["version"]
    assert all(item["progress"] == [] for item in alert["evidence"])
    # The periodic dispatcher runs every 15 seconds while the alert remains active.
    deadline = monotonic() + 35
    while not (notices := INBOX["notices"](advisor, "research_alert", id=alert["id"])):
        assert monotonic() < deadline, "未收到有来源的两周进展提醒通知"
        sleep(0.25)
    [notice] = notices
    assert advisor.request("GET", INBOX["source_path"](notice)) == notice["source"]
    contrary = "对照无信号，已排除光源导致的误差"
    revised = REVIEWS["revise"](other.client, report_url(other, recent), late["version"], progress=[
        {"conclusion": contrary},
    ])
    assert revised["progress"][0]["valid"] and revised["progress"][0]["conclusion"] == contrary
    ALERTS["assert_resolved"](ALERTS["fetch_alerts"](advisor, other), alert)
    assert advisor.request("GET", "meetings") == []
    rows = assert_board_unique(INBOX["board"](advisor))
    assert {owner.id, other.id, missing.id, accounts.unopened["id"]} <= rows.keys()
    assert rows[owner.id]["mainProgress"]["id"] == latest["progress"][0]["id"]
    assert rows[owner.id]["report"]["weekStart"] == str(recent)
    assert rows[missing.id]["report"]["state"] == "missing"
    assert rows[other.id]["progress"]["conclusion"] == contrary
    print("R20 HTTP 1/4: 三周无会，三周计划共享同一任务和原期限；逐日 14 条日志、缺报、两周提醒及否定结论", flush=True)
    return main, shared, long, long_log, weeks, original, latest


def pending_tasks(db, accounts, today):
    advisor, student = accounts.advisor.client, accounts.student.client
    proposed = student.request("POST", "topics", {"title": PROPOSAL_TITLE}, status=201)
    TOPICS["decide"](student, proposed, "approve", **FORBIDDEN)
    due = datetime.now(SUBMISSIONS["TASK_ZONE"]).date()
    created = SUBMISSIONS["create"](student, INDEPENDENT_TITLE, dueDate=str(due))
    task = created["task"]
    assert task["confirmation"] == "pending" and task["topicId"] is None
    SUBMISSIONS["status"](student, created, "in_progress")
    student_file = MEMBERS["upload"](student, task, "student_material", "r20-independent-student")
    advisor_file = MEMBERS["upload"](advisor, task, "advisor_reference", "r20-independent-advisor")
    log = MEMBERS["add_log"](student, task, document("独立复测原始读数"))
    ready = SUBMISSIONS["status"](student, MEMBERS["task_details"](student, task), "pending_review")
    [submitted] = ready["submissions"]
    assert (submitted["onTime"], submitted["acceptedAt"], submitted["dueAtSubmission"]) == (True, None, str(due))
    assert student.request("GET", TOPICS["topic_path"](proposed))["state"] == "proposed"
    SUBMISSIONS["simulate_next_day"](db, ready)
    # Use a separate on-time pending review in the inbox so the deliberately overdue task is distinguishable.
    review = REPORTS["create_task"](advisor, accounts.student, "待导师单独验收")
    MEMBERS["transition"](student, review, "pending_review")
    overdue = REPORTS["create_task"](advisor, accounts.student, "需催办的超期事项",
                                     dueDate=str(today - timedelta(days=5)))
    pending = student.request("POST", f"tasks/{overdue['id']}/deadline-requests", {
        "version": overdue["version"], "requestedDueDate": str(today + timedelta(days=7)), "note": "等待校准参数复核",
    }, status=201)["pendingDeadlineRequest"]
    relevant = {"deadline_change": pending["id"], "overdue": overdue["id"], "pending_review": review["id"]}
    for filters in ({}, {"todo": "deadline_change"}, {"todo": "pending_review"}, {"attention": "overdue"}):
        [row] = list(assert_board_unique(INBOX["board"](advisor, name=accounts.student.person["name"], **filters)).values())
        assert row["studentId"] == accounts.student.id
        assert {(kind, ident) for kind, ident in relevant.items()} <= {
            (item["kind"], item["id"]) for item in row["todos"]
        }
    return task, log, student_file, advisor_file, relevant


def require_scope_confirmation(accounts, shared, task, log, student_file, advisor_file):
    advisor, owner, reader = accounts.advisor.client, accounts.student.client, accounts.other.client
    files = (student_file, advisor_file)
    request = SCOPE["create_request"](owner, [task], shared)
    SCOPE["preview"](owner, request, **FORBIDDEN)
    preview = SCOPE["preview"](advisor, request)
    SCOPE["decide"](owner, request, "approve", preview, **FORBIDDEN)
    SCOPE["assert_hidden"](reader, task, log, files)
    SCOPE["assert_decided"](SCOPE["decide"](advisor, request, "cancel"), request, "cancelled")
    assert MEMBERS["task_details"](advisor, task)["task"]["topicId"] is None
    SCOPE["assert_hidden"](reader, task, log, files)

    request = SCOPE["create_request"](owner, [task], shared)
    preview = SCOPE["preview"](advisor, request)
    MEMBERS["preview"](owner, shared, "add", accounts.fourth, **FORBIDDEN)
    MEMBERS["change_members"](advisor, shared, "add", accounts.fourth)
    SCOPE["decide"](advisor, request, "approve", preview, **MEMBERS["STALE"])
    SCOPE["assert_hidden"](reader, task, log, files)
    SCOPE["assert_hidden"](accounts.fourth.client, task, log, files)

    updated = SCOPE["preview"](advisor, request)
    assert set(updated["memberIds"]) == {*preview["memberIds"], accounts.fourth.id}
    fresh_file = MEMBERS["upload"](advisor, task, "advisor_reference", "r20-scope-added-advisor")
    SCOPE["decide"](advisor, request, "approve", updated, **MEMBERS["STALE"])
    assert MEMBERS["task_details"](advisor, task)["task"]["topicId"] is None
    SCOPE["assert_hidden"](reader, task, log, (*files, fresh_file))

    confirmed = SCOPE["preview"](advisor, request)
    assert confirmed["attachmentCount"] == updated["attachmentCount"] + 1
    SCOPE["assert_decided"](SCOPE["decide"](advisor, request, "approve", confirmed), request, "approved")
    for member in (accounts.other, accounts.fourth):
        assert MEMBERS["task_details"](member.client, task)["task"]["topicId"] == shared["id"]
        SCOPE["assert_versions"](member.client, task, log, accounts.student, document("独立复测原始读数"))
        for material in (*files, fresh_file):
            MEMBERS["assert_download"](member.client, material)
    return {**task, "files": [file_fixture(material) for material in (*files, fresh_file)]}


def collaboration(db, accounts, shared, weeks, today):
    advisor, owner, reader = accounts.advisor.client, accounts.student, accounts.other
    task, log, student_file, advisor_file, inbox = pending_tasks(db, accounts, today)
    historical, first_log, first, first_student, first_advisor, retained = MEMBERS["completed_materials"](
        advisor, owner, shared, COMPLETE_TITLE, "r20-before-join",
    )
    assert reader.client.request("GET", "tasks") == []
    SCOPE["assert_hidden"](reader.client, historical, first_log, (first_student, first_advisor, retained))
    MEMBERS["change_members"](advisor, shared, "add", reader)
    assert reader.client.request("GET", TOPICS["topic_path"](shared))["id"] == shared["id"]
    [accessible] = reader.client.request("GET", f"tasks?topicId={shared['id']}")
    assert accessible["id"] == historical["id"] and accessible["status"] == "completed"
    SCOPE["assert_versions"](reader.client, historical, first_log, owner, first, MEMBERS["SECOND_LOG"])
    for material in (first_student, first_advisor, retained):
        MEMBERS["assert_download"](reader.client, material)
    MEMBERS["assert_read_only"](advisor, reader.client, historical, first_log, first_student, first_advisor)

    ongoing = MEMBERS["create_task"](advisor, owner, ONGOING_TITLE, shared)["task"]
    MEMBERS["transition"](owner.client, ongoing, "in_progress")
    log_new = MEMBERS["add_log"](owner.client, ongoing, document(NEW_LOGS[0]))
    second = owner.client.request("PATCH", MEMBERS["log_path"](ongoing, log_new), {
        "version": 1, "blocks": document(NEW_LOGS[1]),
    })
    assert second["version"] == 2
    late_student = MEMBERS["upload"](owner.client, ongoing, "student_material", "r20-after-join-student")
    late_advisor = MEMBERS["upload"](advisor, ongoing, "advisor_reference", "r20-after-join-advisor")
    SCOPE["assert_versions"](reader.client, ongoing, log_new, owner, document(NEW_LOGS[0]), NEW_LOGS[1])
    for material in (late_student, late_advisor):
        MEMBERS["assert_download"](reader.client, material)
    MEMBERS["assert_read_only"](advisor, reader.client, ongoing, log_new, late_student, late_advisor)
    journal_day = today - timedelta(days=1)
    journal = REPORTS["write_journal"](accounts, owner, journal_day, PRIVATE_LOG, [ongoing])
    advisor.request("POST", journal + "/comments", {"text": PRIVATE_COMMENT})
    weekly = report_url(owner, weeks[0])
    for client in (owner.client, advisor):
        assert client.request("GET", task_url(ongoing) + "/journal-links")
        assert PRIVATE_COMMENT in json.dumps(client.request("GET", journal), ensure_ascii=False)
        assert client.request("GET", weekly)["summary"] == PRIVATE_REPORT
    assert reader.client.request("GET", task_url(ongoing) + "/journal-links") == []
    for path in (journal, journal + "/tasks", weekly):
        REPORTS["assert_absent"](reader.client.request("GET", path, **MISSING),
                                 PRIVATE_LOG, PRIVATE_COMMENT, PRIVATE_REPORT)
    reopened = require_scope_confirmation(accounts, shared, task, log, student_file, advisor_file)
    print("R20 HTTP 2/4: 无任务协作者下载师生附件并读取前后日志版本；拒绝私有来源和改写；扩权取消、材料及接收人变化拒绝旧确认", flush=True)
    return {
        "topic": shared,
        "historical": {**historical, "logId": first_log["id"], "versions": [MEMBERS["FIRST_LOG"], MEMBERS["SECOND_LOG"]],
                       "files": [file_fixture(file) for file in (first_student, first_advisor)],
                       "retainedFile": file_fixture(retained)},
        "ongoing": {**ongoing, "logId": log_new["id"], "versions": list(NEW_LOGS),
                    "files": [file_fixture(file) for file in (late_student, late_advisor)]},
        "independent": reopened, "journalDay": str(journal_day), "weekly": weekly,
    }, inbox


def correct_across_weeks(accounts, main, shared, long, long_log, weeks, original, latest):
    advisor, member, student = accounts.advisor.client, accounts.student, accounts.student.client
    old, middle, recent = weeks
    title_request = TOPICS["request_title"](member, MAIN_NEW)
    assert TOPICS["main_topic"](member, MAIN_OLD)["id"] == main["id"]
    accounts.peer.client.request("POST", title_request + "/decision", {"outcome": "approved"}, **FORBIDDEN)
    advisor.request("POST", title_request + "/decision", {"outcome": "approved"})
    assert TOPICS["main_topic"](member, MAIN_NEW)["id"] == main["id"]
    assert MEMBERS["task_details"](student, long)["task"]["topicId"] == main["id"]
    assert student.request("GET", history_url(long, long_log))[0]["blocks"] == document(LONG_LOG)

    affected, untouched = latest["progress"]
    path = f"progress/{affected['id']}/corrections"
    correction = {"version": affected["version"], "valid": False, "topicId": main["id"], "reason": CORRECTION}
    student.request("POST", path, correction, **FORBIDDEN)
    before = REVIEWS["note_ids"](student)
    corrected = advisor.request("POST", path, correction)
    assert corrected["corrections"][-1]["reason"] == CORRECTION and not corrected["valid"]
    new = REVIEWS["new_notices"](student, before)
    assert len(new) == 1
    assert student.request("GET", f"notifications/{new[0]['id']}/source")
    current_report = student.request("GET", report_url(member, recent))
    previous = student.request("GET", f"{report_url(member, recent)}?version={latest['version']}")
    by_id = {item["id"]: item for item in current_report["progress"]}
    assert set(by_id) == {affected["id"], untouched["id"]}
    assert by_id[untouched["id"]] == untouched
    for key in ("version", "valid", "topicId", "conclusion", "corrections"):
        assert by_id[affected["id"]][key] == corrected[key], key
    historical = {item["id"]: item for item in previous["progress"]}
    assert set(historical) == {affected["id"], untouched["id"]}
    assert historical[untouched["id"]] == untouched
    prior = historical[affected["id"]]
    for key in ("valid", "topicId", "conclusion", "weekStart", "sourceId"):
        assert prior[key] == affected[key], key
    assert prior["attribution"] == {"kind": "topic", "id": main["id"], "title": MAIN_OLD}
    assert prior["corrections"] == corrected["corrections"]
    assert set(REVIEWS["effective"](advisor, member, recent, topic=shared)) == {untouched["id"]}
    assert not REVIEWS["effective"](advisor, member, recent, topic=main)
    _, row = INBOX["board_row"](advisor, member)
    assert row["mainProgress"]["id"] == original["progress"][0]["id"]
    assert row["mainProgress"]["weekStart"] == str(old)
    assert row["progress"]["id"] == untouched["id"]
    alerts = ALERTS["active_alerts"](ALERTS["fetch_alerts"](advisor, member))
    [main_alert] = [alert for alert in alerts.values() if alert["reason"] == "no_progress"]
    assert main_alert["scope"] == "main" and main_alert["topicId"] == main["id"]
    ALERTS["assert_weeks"](main_alert, middle, recent)
    print("R20 HTTP 3/4: 主课题原链接及任务日志可回查；跨周纠正重算工作台，其他课题无变化；当事人收到通知、原因及旧版", flush=True)


def meetings_and_departure(db, accounts, shared, long, long_log, original, today, inbox):
    advisor, owner, student = accounts.advisor.client, accounts.student, accounts.student.client
    # Keep both held meetings after the three completed report weeks, including Monday runs.
    current = REPORTS["week_of"](today)
    work_day = max(current, today - timedelta(days=2))
    literature_day = max(current, today - timedelta(days=1))
    prior = RECAP["presentation"](accounts, owner, work_day, "work", "成像工作回顾", body="留存原组会工作材料")
    RECAP["set_held_time"](db, prior, "00:00:00")
    prior_path = RECAP["presentation_path"](prior)
    score = advisor.request("GET", prior_path)["score"]
    advisor.request("PUT", prior_path + "/score", {"scoreVersion": score["version"], "score": 5})

    record = MEETING["record"]
    command = MEETING["existing"](MEMBERS["task_details"](advisor, long), "link")
    linked = record(advisor, prior, command)
    review = advisor.request("GET", f"tasks/{inbox['pending_review']}")
    accepted = record(advisor, prior, MEETING["existing"](review, "accept", version=review["task"]["version"]))
    assert accepted["current"]["status"] == "completed"
    row = INBOX["board_row"](advisor, owner)[1]
    items = {(item["kind"], item["id"]) for item in row["todos"]}
    assert {("deadline_change", inbox["deadline_change"]), ("overdue", inbox["overdue"])} <= items
    assert ("pending_review", inbox["pending_review"]) not in items
    assert_board_unique(INBOX["board"](advisor))

    assignment = MEETING["new_task"]("会中交办样本归档")
    assigned = record(advisor, prior, assignment)
    repeated = record(advisor, prior, assignment, status=200)
    assert repeated == assigned
    assert len([task for task in student.request("GET", "tasks") if task["title"] == "会中交办样本归档"]) == 1
    assignment_notices = MEETING["notices"](student, assigned["taskId"])
    assert len(assignment_notices) == 1
    second = RECAP["presentation"](accounts, owner, today + timedelta(days=7), "work", "下次工作回顾")
    before = RECAP["recap"](student, second)
    assert before["previousWorkId"] == prior["presentationId"]
    literature = RECAP["presentation"](accounts, owner, literature_day, "literature",
                                       "中间一次文献报告", body="有效文献汇报")
    RECAP["set_held_time"](db, literature, "00:00:00.000001")
    lit_path = RECAP["presentation_path"](literature)
    lit_score = advisor.request("GET", lit_path)["score"]
    advisor.request("PUT", lit_path + "/score", {"scoreVersion": lit_score["version"], "score": 4})
    after = RECAP["recap"](student, second)
    for field in ("previousWorkId", "from", "previousDecisions"):
        assert after[field] == before[field]

    new_due = str(today + timedelta(days=16))
    current = MEMBERS["task_details"](advisor, long)
    revised = advisor.request("PATCH", task_url(long), {"version": current["task"]["version"], "dueDate": new_due})
    assert revised["task"]["dueDate"] == new_due
    decision = next(row for row in MEETING["decision_history"](advisor, prior) if row["id"] == linked["id"])
    assert decision["then"] == linked["then"]
    assert decision["then"]["dueDate"] == long["dueDate"] and decision["current"]["dueDate"] == new_due
    saved = advisor.request("GET", f"{report_url(owner, original['weekStart'])}?version={original['version']}")
    assert REPORTS["task_records"](saved, long) == REPORTS["task_records"](original, long)
    assert advisor.request("GET", prior_path)["score"]["value"] == 5
    assert advisor.request("GET", lit_path)["score"]["value"] == 4
    assert advisor.request("GET", "meeting-stats")
    assert_no_ranking(advisor.request("GET", f"people/{owner.id}/research"))
    assert_no_ranking(student.request("GET", f"people/{owner.id}/research"))
    assert_no_ranking(advisor.request("GET", f"research/board/{owner.id}"))

    # An already departed member with open work needs a separate handoff.
    departed = accounts.fourth
    work = MEMBERS["create_task"](advisor, departed, "离组后交接的协作任务", shared)["task"]
    MEMBERS["transition"](departed.client, work, "in_progress")
    log = MEMBERS["add_log"](departed.client, work, document("离组者留下的真实操作记录"))
    material = MEMBERS["upload"](departed.client, work, "student_material", "r20-departure")
    notices = MEMBERS["task_receipts"](departed.client, work)
    assert notices
    profile = advisor.request("GET", f"people/{departed.id}")
    advisor.request("POST", f"people/{departed.id}/departure", {
        "version": profile["version"], "kind": "graduated", "note": "已完成本次离组核对",
    }, status=204)
    departed.client.request("GET", task_url(work), **FORBIDDEN)
    MEMBERS["raw_request"](departed.client, "GET", material.url, 404)
    assert MEMBERS["task_details"](advisor, work)["task"]["assignee"]["id"] == departed.id
    moved = SCOPE["reassign"](advisor, work, accounts.other)
    assert moved["assignee"]["id"] == accounts.other.id
    assert accounts.other.client.request("GET", history_url(work, log))[0]["author"]["id"] == departed.id
    MEMBERS["assert_download"](accounts.other.client, material)
    assert student.request("GET", history_url(long, long_log))[0]["author"]["id"] == owner.id
    print("R20 HTTP 4/4: 会中交办幂等、验收仅移除对应待办；文献不改回顾、评分可读；改期保留原快照；离组后旧附件失权并另交接", flush=True)
    return {"prior": prior, "literature": literature, "next": second, "oldDue": long["dueDate"], "newDue": new_due,
            "longTask": long}


def person_fixture(member):
    return {"id": member.id, "name": member.person["name"]}


def test_r20(db, _origin, accounts):
    today = date.fromisoformat(accounts.student.client.request("GET", "journals")["today"])
    main, shared, long, long_log, weeks, original, latest = weekly_work_without_meetings(db, accounts, today)
    materials, inbox = collaboration(db, accounts, shared, weeks, today)
    correct_across_weeks(accounts, main, shared, long, long_log, weeks, original, latest)
    meetings = meetings_and_departure(db, accounts, shared, long, long_log, original, today, inbox)
    [submission] = MEMBERS["task_details"](accounts.advisor.client, materials["independent"])["submissions"]
    return {
        **materials, "meetings": meetings, "student": person_fixture(accounts.student),
        "reader": person_fixture(accounts.browser_reader), "missing": person_fixture(accounts.third),
        "latestReport": report_url(accounts.student, weeks[-1]), "latestVersion": latest["version"],
        "submission": submission,
        "pdfs": {purpose: b64encode(MEMBERS["pdf"](f"r20 browser {purpose}")).decode("ascii")
                 for purpose in ("student_material", "advisor_reference")},
        "texts": {"journal": PRIVATE_LOG, "comment": PRIVATE_COMMENT, "summary": PRIVATE_REPORT,
                  "early": EARLY_RESULT, "later": LATER_RESULT, "other": OTHER_RESULT, "correction": CORRECTION},
    }
