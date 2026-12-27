"""Verify private work recaps and explicit publication through the leased HTTP service."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
import json
import os
from pathlib import Path
import runpy
from urllib.parse import urlencode
from uuid import UUID, uuid4

from host_db import query


TOOLS = Path(__file__).resolve().parents[2]
BOARD = runpy.run_path(str(Path(__file__).with_name("r01.py")))
REVIEW = runpy.run_path(str(Path(__file__).with_name("r13.py")))
REPORTS = REVIEW["REPORTS"]
MEETINGS = runpy.run_path(str(TOOLS / "test-meeting-report"))
paragraph = BOARD["paragraph"]
raw_request = MEETINGS["raw_request"]
EXPECTED_MIGRATION = 40
MISSING = {"status": 404, "code": "NOT_FOUND"}
FORBIDDEN = {"status": 403, "code": "FORBIDDEN"}
INVALID = {"status": 422, "code": "INVALID_FIELDS"}
STALE_PREVIEW = {"status": 409, "code": "RECAP_PREVIEW_STALE"}

CURRENT_TITLE = "R16 本次工作汇报"
CURRENT_BODY = "R16 本次汇报的原始正文"
CURRENT_MINUTES = "R16 本场既有会议纪要"
QUESTION = "R16 原问答：是否已完成对照？"
ANSWER = "R16 原问答：沿用相同样本批次。"
OLD_TASK = "R16 上次汇报前已立项且未变化的任务"
PAUSED_TASK = "R16 暂缓但未结的任务"
PROGRESS = "R16 补测确认仪器校准偏移。"
PRIVATE_PROGRESS = "R16 私人结论：新批次的所有初始读数。"
LATE_PROGRESS = "R16 后一周才整理出前一周的独立结论。"
INVALID_PROGRESS = "R16 已被导师纠正为无效的旧推断。"
REVOKED_PROGRESS = "R16 后来失去来源权限的实验结论。"
AFTER_MEETING_PROGRESS = "R16 本场后才手填的同周结论。"
PRIVATE_PLAN = "R16 私人周计划：复测两组样本。"
PRIVATE_NOTE = "R16 导师内部备注中的姓名和材料"
PRIVATE_LOG = "R16 私有任务日志保存的原始读数"
PRIVATE_MARKERS = (PROGRESS, PRIVATE_PROGRESS, LATE_PROGRESS, INVALID_PROGRESS, REVOKED_PROGRESS,
                   PRIVATE_PLAN, PRIVATE_NOTE, PRIVATE_LOG)

# Configure only the policies needed by fixtures before the runner starts its server.
file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
for owner in ("presentation.slides", "task.student_material", "task.advisor_reference"):
    file_policies[owner] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)


def presentation(accounts, student, day, kind, title, *, body=None, attendees=(), held_time=None):
    advisor = accounts.advisor.client
    meeting = advisor.request("POST", "meetings", {
        "heldDate": str(day), "heldTime": held_time, "title": title, "attendeeIds": [accounts.advisor.id, *attendees],
    }, status=201)
    [scheduled] = advisor.request("POST", f"meetings/{meeting['id']}/presentations", {
        "presenterId": student.id, "kind": kind,
    }, status=201)["presentations"]
    if body is not None:
        save_body(student.client, scheduled["id"], paragraph(body))
    return {"meetingId": meeting["id"], "presentationId": scheduled["id"], "date": str(day)}


def presentation_path(report):
    return f"presentations/{report['presentationId']}"


def save_body(actor, presentation_id, blocks):
    path = f"presentations/{presentation_id}"
    detail = actor.request("GET", path)
    return actor.request("PUT", path + "/body", {"version": detail["version"], "blocks": blocks})


def set_held_time(db, report, time):
    # Imported timestamps may contain seconds or fractions unavailable in scheduling forms.
    day = date.fromisoformat(report["date"])
    key = UUID(report["meetingId"])
    query(db, f"UPDATE labtrack.meeting SET held_at = '{day} {time}+08'::timestamptz WHERE id = '{key}'")


def prepare_presentations(accounts, today, week):
    owner, other = accounts.student, accounts.other
    advisor, student = accounts.advisor.client, owner.client
    earlier = presentation(accounts, owner, week - timedelta(days=26), "work", "R16 较早工作汇报",
                           body="R16 正文有效的上一轮工作材料")
    last = presentation(accounts, owner, week - timedelta(days=19), "work", "R16 上次工作汇报仅有课件")
    slides_path = f"/api/file-owners/presentation/{last['presentationId']}/slides/files"
    slides, _ = raw_request(student, "POST", slides_path + "?filename=r16-last-work.pdf", 201,
                            MEETINGS["make_pdf"]("R16 slides-only work"))
    slide_id = json.loads(slides)["id"]
    last_detail = student.request("GET", presentation_path(last))
    assert last_detail["hasEffectiveMaterial"] and not last_detail["hasEffectiveBody"]

    literature = presentation(accounts, owner, week - timedelta(days=12), "literature", "R16 文献汇报",
                              body="R16 文献材料")
    score = advisor.request("GET", presentation_path(literature))["score"]
    advisor.request("PUT", presentation_path(literature) + "/score", {"scoreVersion": score["version"], "score": 5})
    empty = presentation(accounts, owner, week - timedelta(days=11), "work", "R16 空排期", body="  ")
    question_only = student.request("POST", presentation_path(empty) + "/qa", {"question": "R16 排期讨论？"}, status=201)
    assert not question_only["hasEffectiveMaterial"], question_only
    other_work = presentation(accounts, other, week - timedelta(days=10), "work", "R16 旁听他人工作汇报",
                              body="R16 他人有效工作材料", attendees=(owner.id,))
    other_meeting = student.request("GET", f"meetings/{other_work['meetingId']}")
    assert owner.id in {row["personId"] for row in other_meeting["attendees"]}

    current = presentation(accounts, owner, week - timedelta(days=1), "work", CURRENT_TITLE,
                           body=CURRENT_BODY, attendees=(other.id,), held_time="12:00")
    current_path = presentation_path(current)
    current_detail = student.request("POST", current_path + "/qa", {"question": QUESTION, "answer": ANSWER}, status=201)
    advisor.request("PUT", current_path + "/score", {"scoreVersion": current_detail["score"]["version"], "score": 4})
    advisor.request("PUT", current_path + "/advisor-notes/me", {"content": PRIVATE_NOTE})
    meeting_path = f"meetings/{current['meetingId']}"
    meeting = advisor.request("GET", meeting_path)
    advisor.request("PUT", meeting_path + "/minutes", {"minutesVersion": meeting["minutesVersion"],
                                                         "blocks": paragraph(CURRENT_MINUTES)})
    scheduled = presentation(accounts, owner, today + timedelta(days=1), "work", "R16 未来场有已保存材料",
                             body="R16 未来排期的材料")
    upcoming = presentation(accounts, owner, today + timedelta(days=3), "work", "R16 未来场尚待汇报")
    return (earlier, last, slides_path + "/" + slide_id, literature, other_work, current, scheduled, upcoming)


def backdate_task(db, task, day, time="11:00:00"):
    instant = f"{day} {time}+08"
    REPORTS["backdate_task"](db, task, instant)
    query(db, f"UPDATE labtrack.task SET updated_at = '{instant}'::timestamptz WHERE id = '{UUID(task['id'])}'")


def prepare_tasks(db, accounts, before, meeting_day):
    owner, advisor = accounts.student, accounts.advisor.client
    student = owner.client

    def assign(title):
        return advisor.request("POST", "tasks", {"assigneeId": owner.id, "title": title}, status=201)["task"]

    old = assign(OLD_TASK)
    paused = assign(PAUSED_TASK)
    advisor.request("POST", f"tasks/{paused['id']}/disposition", {
        "version": paused["version"], "action": "pause", "reviewOn": str(meeting_day + timedelta(days=14)),
        "note": "R16 等待检修",
    })
    target = assign("R16 合并目标仍未结")
    stopped = assign("R16 终止任务")
    merged = assign("R16 被合并任务")
    planned = assign("R16 转为周计划的任务")
    completed = assign("R16 已完成任务")
    declined = student.request("POST", "tasks", {"title": "R16 未采纳任务"}, status=201)["task"]
    advisor.request("POST", "tasks/confirmations", {"items": [{"taskId": declined["id"], "version": declined["version"],
                     "decision": "decline", "note": "R16 已有同类安排"}]})
    for task, action, extra in (
        (stopped, "stop", {"note": "R16 停止过时路线"}),
        (merged, "merge", {"targetTaskId": target["id"]}),
        (planned, "to_plan", {"weekStart": str(REPORTS["week_of"](before))}),
    ):
        advisor.request("POST", f"tasks/{task['id']}/disposition", {
            "version": task["version"], "action": action, "note": "", **extra,
        })
    advisor.request("POST", f"tasks/{completed['id']}/status", {"version": completed["version"], "status": "completed"})
    for task in (old, paused, target, stopped, merged, planned, completed, declined):
        backdate_task(db, task, before)
    same_day = assign("R16 本场结束后才交办的任务")
    backdate_task(db, same_day, meeting_day, "15:00:00")
    assert [event["kind"] for event in student.request("GET", f"tasks/{old['id']}")["timeline"]] == ["created"]
    return {old["id"]: "active", paused["id"]: "paused", target["id"]: "active"}


def prepare_private_facts(db, accounts, week, meeting_day):
    owner, advisor = accounts.student, accounts.advisor.client
    student = owner.client
    earliest, evidence_week, report_week = (week - timedelta(days=days) for days in (28, 14, 7))
    query(db, f"UPDATE labtrack.weekly_report_settings SET enabled_at = '{earliest} 08:00:00+08'::timestamptz")
    REPORTS["earlier_membership"](db, owner, earliest - timedelta(days=7))
    REPORTS["earlier_membership"](db, accounts.other, earliest - timedelta(days=7))
    outside = "R16 前一场工作汇报之前的独立结论。"
    REVIEW["submit_report"](owner, earliest, progress=[{"conclusion": outside}])

    original = REPORTS["create_topic"](advisor, owner, "R16 最初的课题")
    corrected = REPORTS["create_topic"](advisor, owner, "R16 纠正后的课题")
    for topic in (original, corrected):
        REPORTS["backdate_topic"](db, topic, earliest)
    evidence_day = evidence_week + timedelta(days=2)
    journal_path = REPORTS["write_journal"](accounts, owner, evidence_day, PRIVATE_LOG, [])
    report_path = REVIEW["report_path"](owner, evidence_week)
    [journal] = student.request("GET", report_path)["journals"]
    link_conclusion = f"R16 复查未公开周报 /{report_path}"
    recorded = REVIEW["submit_report"](owner, evidence_week, progress=[
        {"conclusion": PROGRESS, "sourceId": journal["id"], "topicId": original["id"]},
        {"conclusion": PRIVATE_PROGRESS}, {"conclusion": INVALID_PROGRESS}, {"conclusion": link_conclusion},
    ])
    shared, private, invalid, linked = recorded["progress"]
    for entry, valid, topic_id in ((shared, True, corrected["id"]), (invalid, False, None)):
        advisor.request("POST", f"progress/{entry['id']}/corrections", {
            "version": entry["version"], "valid": valid, "topicId": topic_id, "reason": "R16 核对实验边界",
        })

    revoked_task = REPORTS["create_task"](advisor, owner, "R16 后续转派的独立任务")
    files = [REPORTS["upload"](actor, revoked_task, purpose, label) for actor, purpose, label in (
        (student, "student_material", "r16-private-student"), (advisor, "advisor_reference", "r16-private-advisor"),
    )]
    evidence = REPORTS["add_log"](student, revoked_task, PRIVATE_LOG, [files[0][0]])
    backdate_task(db, revoked_task, report_week + timedelta(days=2))
    later = REVIEW["submit_report"](owner, report_week, progress=[
        {"id": shared["id"]}, {"conclusion": LATE_PROGRESS, "sourceId": journal["id"]},
        {"conclusion": REVOKED_PROGRESS, "sourceId": evidence["id"], "taskId": revoked_task["id"]},
        {"conclusion": AFTER_MEETING_PROGRESS},
    ])
    late = next(entry for entry in later["progress"] if entry["conclusion"] == LATE_PROGRESS)
    revoked = next(entry for entry in later["progress"] if entry["conclusion"] == REVOKED_PROGRESS)
    REVIEW["submit_report"](owner, week, progress=[{"conclusion": "R16 本场以后的新一周结论"}])
    other_report = REVIEW["submit_report"](accounts.other, report_week, progress=[{"conclusion": "R16 他人的独立结论"}])
    plan = REPORTS["create_plan"](student, report_week, goal=PRIVATE_PLAN)
    plan = student.request("PATCH", f"weekly-items/{plan['id']}", {"version": plan["version"], "result": "partial"})
    after_meeting = REPORTS["create_plan"](student, report_week, goal="R16 本场结束后才补建的同周计划")
    friday = report_week + timedelta(days=4)
    query(db, f"""
        UPDATE labtrack.weekly_item SET created_at = '{friday} 10:00:00+08'::timestamptz
        WHERE id = '{UUID(plan['id'])}';
        UPDATE labtrack.weekly_item SET created_at = '{meeting_day} 15:00:00+08'::timestamptz
        WHERE id = '{UUID(after_meeting['id'])}';
    """)
    REPORTS["create_plan"](student, week, goal="R16 本场以后的新一周计划")
    REPORTS["create_plan"](accounts.other.client, report_week, goal="R16 他人的周计划")

    return {"shared": shared, "private": private, "late": late, "revoked": revoked, "outside": outside, "linked": linked,
            "corrected": corrected, "plan": plan, "evidenceWeek": evidence_week,
            "reportWeek": report_week, "revokedTask": revoked_task, "files": files, "journal": journal_path,
            "journalId": journal["id"],
            "otherProgress": other_report["progress"][0]}


def recap(actor, report, *, expected=None, **bounds):
    path = presentation_path(report) + "/research-recap"
    return actor.request("GET", path + ("?" + urlencode(bounds) if bounds else ""), **(expected or {}))


def check_boundaries(db, accounts, today, reports):
    earlier, last, slide_url, literature, other_work, current, scheduled, upcoming = reports
    student, advisor, other = accounts.student.client, accounts.advisor.client, accounts.other.client
    assert recap(student, current)["previousWorkId"] == last["presentationId"]
    assert recap(advisor, upcoming)["previousWorkId"] == current["presentationId"], scheduled
    assert recap(advisor, upcoming)["to"] == str(today)
    recap(student, literature, expected=MISSING)
    outset = date.fromisoformat(earlier["date"]) - timedelta(days=20)
    other_id = UUID(accounts.other.id)
    query(db, f"UPDATE labtrack.person SET joined_at = '{outset} 10:00:00+08'::timestamptz WHERE id = '{other_id}'")
    first = recap(other, other_work)
    assert first["previousWorkId"] is None and first["from"] == str(outset), first
    earliest = advisor.request("POST", "tasks", {"assigneeId": str(other_id), "title": "R16 第一条可追溯记录"},
                               status=201)["task"]
    record_day = outset + timedelta(days=3)
    backdate_task(db, earliest, record_day)
    query(db, f"UPDATE labtrack.person SET joined_at = NULL WHERE id = '{other_id}'")
    first = recap(other, other_work)
    assert first["previousWorkId"] is None and first["from"] == str(record_day), first

    slide, _ = raw_request(student, "GET", "/api/files/" + slide_url.rsplit("/", 1)[1], 200)
    raw_request(student, "DELETE", slide_url, 204)
    assert not student.request("GET", presentation_path(last))["hasEffectiveMaterial"]
    assert recap(student, current)["previousWorkId"] == earlier["presentationId"]
    raw_request(student, "POST", slide_url.rsplit("/", 1)[0] + "?filename=r16-restored.pdf", 201, slide)
    assert recap(student, current)["previousWorkId"] == last["presentationId"]


def check_same_day_schedule(accounts, today):
    advisor, student = accounts.advisor.client, accounts.other
    day = today - timedelta(days=2)

    def schedule(label, held_time):
        return presentation(accounts, student, day, "work", label, body="有效材料", held_time=held_time)

    morning = schedule("R16 当天上午", "09:10")
    same_time = schedule("R16 同时刻", "14:20")
    date_only = schedule("R16 仅日期", None)
    afternoon = schedule("R16 当天下午", "14:20")

    def previous():
        return recap(student.client, afternoon)["previousWorkId"]

    def reschedule(report, **fields):
        path = f"meetings/{report['meetingId']}"
        version = advisor.request("GET", path)["version"]
        return advisor.request("PATCH", path, {"version": version, **fields})

    assert previous() == morning["presentationId"]
    assert reschedule(date_only, heldTime="11:45")["heldAt"] == f"{day}T03:45:00Z"
    assert previous() == date_only["presentationId"]
    assert reschedule(date_only, heldTime=None)["heldAt"] is None
    assert previous() == morning["presentationId"]
    next_day = day + timedelta(days=1)
    adjusted = reschedule(morning, heldDate=str(next_day))
    assert adjusted["heldAt"] == f"{next_day}T01:10:00Z"
    assert previous() not in {same_time["presentationId"], date_only["presentationId"], morning["presentationId"]}
    assert reschedule(same_time, heldTime="10:30")["heldAt"] == f"{day}T02:30:00Z"
    assert previous() == same_time["presentationId"]


def public_snapshot(actor, report):
    return actor.request("GET", presentation_path(report)), actor.request("GET", f"meetings/{report['meetingId']}")


def check_journal_publication_race(db, origin, accounts, today, upcoming, facts):
    holder, advisor, other = accounts.student.client, accounts.advisor.client, accounts.other.client
    editor = type(holder)(origin)
    for cookie in holder.cookies:
        editor.cookies.set_cookie(cookie)
    journal_path = facts["journal"]
    request = editor.request("POST", journal_path + "/requests", {"reason": "R16 复核实验日志内容"})["requests"][-1]
    editable = advisor.request("POST", journal_path + "/decision", {"requestId": request["id"], "approve": True})
    path = presentation_path(upcoming)
    endpoint = path + "/research-recap/excerpts"
    before = public_snapshot(other, upcoming)
    detail = holder.request("GET", path)
    preview = holder.request("POST", endpoint, {
        "kind": "preview", "version": detail["version"], "from": str(facts["evidenceWeek"]), "to": str(today),
        "progressIds": [facts["shared"]["id"]],
    })
    assert preview["excerpts"] == [PROGRESS]

    # The real edit holds the journal row while paused. A second trigger holds any
    # attempted publication until after that edit commits, even on an unlocked implementation.
    query(db, f"""
        CREATE FUNCTION labtrack.r16_wait_for_clear() RETURNS trigger LANGUAGE plpgsql
            AS $$BEGIN PERFORM pg_sleep(3.5); RETURN NEW; END$$;
        CREATE TRIGGER r16_wait_for_clear BEFORE UPDATE OF filled ON labtrack.journal FOR EACH ROW
            WHEN (OLD.id = '{UUID(facts['journalId'])}' AND OLD.filled AND NOT NEW.filled)
            EXECUTE FUNCTION labtrack.r16_wait_for_clear();
        CREATE FUNCTION labtrack.r16_wait_for_append() RETURNS trigger LANGUAGE plpgsql
            AS $$BEGIN PERFORM pg_sleep(4.5); RETURN NEW; END$$;
        CREATE TRIGGER r16_wait_for_append BEFORE UPDATE OF body_blocks ON labtrack.presentation FOR EACH ROW
            WHEN (OLD.id = '{UUID(upcoming['presentationId'])}') EXECUTE FUNCTION labtrack.r16_wait_for_append();
    """)
    clearing = "wait_event = 'PgSleep' AND query LIKE 'UPDATE labtrack.journal SET blocks=%'"
    waiting = """(wait_event_type = 'Lock' AND lower(query) LIKE '%labtrack.journal%')
                 OR (wait_event = 'PgSleep' AND query LIKE 'UPDATE labtrack.presentation%')"""
    active = """SELECT EXISTS(SELECT 1 FROM pg_stat_activity
                 WHERE datname = current_database() AND pid <> pg_backend_pid() AND ({}))"""
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            clear = pool.submit(editor.request, "PUT", journal_path, {
                "revision": editable["revision"], "blocks": paragraph(" "),
            })
            REPORTS["await_activity"](db, active.format(clearing), "journal edit did not lock the source row")
            confirm = pool.submit(holder.request, "POST", endpoint, {
                "kind": "confirm", "previewId": preview["previewId"],
            }, status=(201, 409))
            REPORTS["await_activity"](db, active.format(waiting), "confirmation did not overlap the journal edit")
            locked = query(db, active.format("wait_event_type = 'Lock' AND lower(query) LIKE '%labtrack.journal%'"))
            blank = clear.result(timeout=7)
            assert blank["filled"] is False
            if locked == "f":
                assert not confirm.done(), "unlocked confirmation completed before the journal edit"
            result = confirm.result(timeout=7)
        assert holder.status == 409 and result["code"] == STALE_PREVIEW["code"], (
            f"journal cleared before confirmation completed, expected HTTP 409, received {holder.status}; "
            f"confirmation waited on journal row: {locked}")
        assert public_snapshot(other, upcoming) == before
        visible = recap(holder, upcoming, **{"from": facts["evidenceWeek"], "to": today})
        assert facts["shared"]["id"] not in {item["id"] for item in visible["progress"]}
        restored = editor.request("PUT", journal_path, {"revision": blank["revision"], "blocks": paragraph(PRIVATE_LOG)})
        assert restored["filled"] is True
        editor.request("POST", journal_path + "/finish", {"revision": restored["revision"]})
        print(f"R16 concurrent journal clearing: edit committed first, recap publish 409, source lock observed: {locked}",
              flush=True)
    finally:
        query(db, """SET lock_timeout = '5s';
            DROP TRIGGER r16_wait_for_clear ON labtrack.journal;
            DROP TRIGGER r16_wait_for_append ON labtrack.presentation;
            DROP FUNCTION labtrack.r16_wait_for_clear(), labtrack.r16_wait_for_append();
        """)


def check_aggregation(accounts, current, last, tasks, facts):
    student, advisor = accounts.student.client, accounts.advisor.client
    value = recap(student, current)
    assert set(value) == {"previousWorkId", "from", "to", "previousDecisions", "openTasks", "progress", "plans"}
    assert value["previousDecisions"] == []
    assert (value["previousWorkId"], value["from"], value["to"]) == (last["presentationId"], last["date"], current["date"])
    assert value == recap(advisor, current)
    open_tasks = {item["id"]: item["disposition"] for item in value["openTasks"]}
    assert open_tasks == {**tasks, facts["revokedTask"]["id"]: "active"}, value["openTasks"]
    progress = {item["id"]: item for item in value["progress"]}
    assert len(progress) == len(value["progress"]) == 5
    assert set(progress) == {facts[name]["id"] for name in ("shared", "private", "late", "revoked", "linked")}, value["progress"]
    corrected = progress[facts["shared"]["id"]]
    assert (corrected["topicId"], corrected["conclusion"]) == (facts["corrected"]["id"], PROGRESS)
    late = progress[facts["late"]["id"]]
    assert (late["weekStart"], late["reportWeekStart"]) == (str(facts["evidenceWeek"]), str(facts["reportWeek"]))
    [plan] = value["plans"]
    assert (plan["id"], plan["goal"], plan["result"]) == (facts["plan"]["id"], PRIVATE_PLAN, "partial")
    REPORTS["assert_absent"](value, INVALID_PROGRESS, AFTER_MEETING_PROGRESS, PRIVATE_NOTE,
                             PRIVATE_LOG, CURRENT_BODY, facts["journal"], *(path for path, _ in facts["files"]))

    end = facts["reportWeek"] + timedelta(days=2)
    filtered = recap(student, current, **{"from": facts["reportWeek"], "to": end})
    assert filtered["previousWorkId"] == last["presentationId"]
    assert (filtered["from"], filtered["to"]) == (str(facts["reportWeek"]), str(end))
    assert {item["id"] for item in filtered["progress"]} == {facts["revoked"]["id"]}
    assert [item["id"] for item in filtered["plans"]] == [plan["id"]]
    assert {item["id"] for item in filtered["openTasks"]} == set(open_tasks)
    wider = recap(student, current, **{"from": facts["evidenceWeek"] - timedelta(days=14)})
    assert facts["outside"] in {item["conclusion"] for item in wider["progress"]}
    recap(student, current, expected=INVALID, **{"from": "bad-date"})
    recap(student, current, expected=INVALID, **{"from": current["date"], "to": last["date"]})
    recap(student, current, expected=INVALID, to=str(date.fromisoformat(current["date"]) + timedelta(days=1)))
    return value


def check_permissions(origin, accounts, current, facts):
    advisor, other = accounts.advisor.client, accounts.other.client
    anonymous = type(other)(origin)
    denied = [recap(anonymous, current, expected={"status": 401, "code": "UNAUTHENTICATED"})]
    for actor in (other, accounts.secretary.client, accounts.admin):
        denied.append(recap(actor, current, expected=FORBIDDEN))
        denied.extend(public_snapshot(actor, current))
        denied.append(actor.request("GET", facts["journal"], **(MISSING if actor is other else FORBIDDEN)))
        for path, _ in facts["files"]:
            if actor is not accounts.admin:
                raw_request(actor, "GET", path, 404, code="NOT_FOUND")
    for response in denied:
        REPORTS["assert_absent"](response, *PRIVATE_MARKERS)
    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": accounts.advisor.account_id})
    assert recap(accounts.admin, current) == recap(advisor, current)
    accounts.admin.request("DELETE", "session/impersonation")
    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": accounts.other.account_id})
    try:
        recap(accounts.admin, current, expected=FORBIDDEN)
    finally:
        accounts.admin.request("DELETE", "session/impersonation")
    absent = {**current, "presentationId": str(uuid4())}
    recap(advisor, absent, expected=MISSING)


def reassign(advisor, task, member):
    path = f"tasks/{task['id']}"
    latest = advisor.request("GET", path)["task"]
    return advisor.request("POST", path + "/reassign", {"version": latest["version"], "assigneeId": member.id})


def check_publication(origin, accounts, current, value, facts):
    holder, advisor, other = accounts.student.client, accounts.advisor.client, accounts.other.client
    path = presentation_path(current)
    endpoint = path + "/research-recap/excerpts"
    original_detail = holder.request("GET", path)
    public_before = public_snapshot(other, current)
    score_before = original_detail["score"]
    stats_before = holder.request("GET", "meeting-stats")
    request = {"kind": "preview", "version": original_detail["version"], "from": value["from"], "to": value["to"],
               "progressIds": [facts["shared"]["id"], facts["revoked"]["id"]]}
    for actor in (advisor, other, accounts.admin):
        result = actor.request("POST", endpoint, request, **FORBIDDEN)
        REPORTS["assert_absent"](result, *PRIVATE_MARKERS)
    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": accounts.student.account_id})
    try:
        assert recap(accounts.admin, current) == value
        accounts.admin.request("POST", endpoint, request, **FORBIDDEN)
    finally:
        accounts.admin.request("DELETE", "session/impersonation")
    holder.request("POST", endpoint, {**request, "progressIds": [facts["otherProgress"]["id"]]}, **INVALID)
    holder.request("POST", endpoint, {**request, "progressIds": [facts["linked"]["id"]]}, **INVALID)
    preview = holder.request("POST", endpoint, request)
    assert preview["excerpts"] == [PROGRESS, REVOKED_PROGRESS]
    assert datetime.fromisoformat(preview["expiresAt"]).utcoffset() is not None
    assert public_snapshot(other, current) == public_before
    confirm = {"kind": "confirm", "previewId": preview["previewId"]}
    other.request("POST", endpoint, confirm, **FORBIDDEN)

    task = facts["revokedTask"]
    reassign(advisor, task, accounts.other)
    holder.request("GET", f"tasks/{task['id']}", **MISSING)
    for file, payload in facts["files"]:
        raw_request(holder, "GET", file, 404, code="NOT_FOUND")
        assert raw_request(other, "GET", file, 200)[0] == payload
    holder.request("POST", endpoint, confirm, **STALE_PREVIEW)
    assert public_snapshot(other, current) == public_before
    after = recap(holder, current)
    assert task["id"] not in {item["id"] for item in after["openTasks"]}
    REPORTS["assert_absent"](after, task["id"], task["title"], PRIVATE_LOG, *(file for file, _ in facts["files"]))

    reassign(advisor, task, accounts.student)
    for file, payload in facts["files"]:
        assert raw_request(holder, "GET", file, 200)[0] == payload
        raw_request(other, "GET", file, 404, code="NOT_FOUND")
    holder.request("POST", endpoint, confirm, **STALE_PREVIEW)
    assert public_snapshot(other, current) == public_before
    new_preview = holder.request("POST", endpoint, request)
    assert new_preview["previewId"] != preview["previewId"]
    assert new_preview["excerpts"] == [PROGRESS, REVOKED_PROGRESS]
    assert public_snapshot(other, current) == public_before
    reassign(advisor, task, accounts.other)
    reassign(advisor, task, accounts.student)
    holder.request("POST", endpoint, {"kind": "confirm", "previewId": new_preview["previewId"]}, **STALE_PREVIEW)
    assert public_snapshot(other, current) == public_before

    selected = {**request, "progressIds": [facts["shared"]["id"]]}
    version_preview = holder.request("POST", endpoint, selected)
    updated = save_body(holder, current["presentationId"], paragraph(CURRENT_BODY + "。"))
    holder.request("POST", endpoint, {"kind": "confirm", "previewId": version_preview["previewId"]}, **STALE_PREVIEW)
    REPORTS["assert_absent"](public_snapshot(other, current), *PRIVATE_MARKERS)
    preview = holder.request("POST", endpoint, {**selected, "version": updated["version"]})
    assert preview["excerpts"] == [PROGRESS]
    publish = {"kind": "confirm", "previewId": preview["previewId"]}
    attempts = REPORTS["write_race"](origin, holder, "POST", endpoint, [publish, publish], (201, 409))
    assert sorted(status for status, _ in attempts) == [201, 409], attempts
    assert next(response for status, response in attempts if status == 409)["code"] == STALE_PREVIEW["code"]
    public_detail, public_meeting = public_snapshot(other, current)
    blocks = public_detail["bodyBlocks"]
    assert blocks[0] == paragraph(CURRENT_BODY + "。")[0]
    assert json.dumps(blocks, ensure_ascii=False).count(PROGRESS) == 1
    assert paragraph(PROGRESS)[0] in blocks
    REPORTS["assert_absent"](public_detail, *PRIVATE_MARKERS[1:], facts["shared"]["id"], facts["journal"],
                             facts["linked"]["conclusion"], '"href"')
    assert public_detail["qaItems"] == original_detail["qaItems"]
    assert public_meeting["minutesBlocks"] == public_before[1]["minutesBlocks"] == paragraph(CURRENT_MINUTES)
    assert holder.request("GET", path)["score"] == score_before
    assert holder.request("GET", "meeting-stats") == stats_before


def test_r16(db, origin, accounts):
    today = date.fromisoformat(accounts.student.client.request("GET", "journals")["today"])
    week = REPORTS["week_of"](today)
    reports = prepare_presentations(accounts, today, week)
    _, last, _, literature, _, current, _, upcoming = reports
    tasks = prepare_tasks(db, accounts, week - timedelta(days=23), date.fromisoformat(current["date"]))
    facts = prepare_private_facts(db, accounts, week, date.fromisoformat(current["date"]))
    check_boundaries(db, accounts, today, reports)
    check_journal_publication_race(db, origin, accounts, today, upcoming, facts)
    check_same_day_schedule(accounts, today)
    value = check_aggregation(accounts, current, last, tasks, facts)
    check_permissions(origin, accounts, current, facts)
    check_publication(origin, accounts, current, value, facts)
    print("R16 HTTP: work boundaries, corrected progress, private sources and confirmed excerpts", flush=True)
    return {**current, "title": CURRENT_TITLE, "body": CURRENT_BODY, "minutes": CURRENT_MINUTES, "question": QUESTION,
            "answer": ANSWER, "previous": last, "literature": literature, "oldTask": OLD_TASK, "pausedTask": PAUSED_TASK,
            "published": PROGRESS, "unpublished": PRIVATE_PROGRESS,
            "plan": PRIVATE_PLAN, "note": PRIVATE_NOTE, "filterWeek": str(facts["reportWeek"]),
            "earlierWeek": str(facts["evidenceWeek"]), "laterProgress": LATE_PROGRESS,
            "revokedProgress": REVOKED_PROGRESS, "revokedTaskId": facts["revokedTask"]["id"], "otherId": accounts.other.id}
