"""Verify research-history source ownership and current read permissions over HTTP."""

from datetime import date, datetime, time, timedelta
import json
import os
from pathlib import Path
import runpy
from urllib.parse import urlencode
from uuid import UUID, uuid4

from host_db import query


board = runpy.run_path(str(Path(__file__).with_name("r01.py")))
materials = runpy.run_path(str(Path(__file__).resolve().parents[2] / "test-task-materials"))
seed = board["seed"]
paragraph = board["paragraph"]

HTTP_TITLE = "R04 转派前的科研任务"
BROWSER_TITLE = "R04 从档案回访的任务"
TASK_LOG = "R04 仅任务读者可见的实验结果"
JOURNAL_BODY = "R04 不可进入档案摘要的独立日志正文"
MEETING_TITLE = "R04 已举行例会"
MEETING_NOTE = "R04 导师内部讨论"

# The runner imports this suite before starting the leased server.
file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
file_policies["task.student_material"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)


def history_path(member):
    return f"people/{member.id}/research"


def history(actor, member, **filters):
    suffix = "?" + urlencode(filters) if filters else ""
    return actor.request("GET", history_path(member) + suffix)


def task_with_log(accounts, title):
    advisor, student = accounts.advisor.client, accounts.student
    created = advisor.request("POST", "tasks", {
        "assigneeId": student.id, "title": title,
    }, status=201)
    task_id = created["task"]["id"]
    path = f"tasks/{task_id}"
    started = student.client.request("POST", path + "/status", {
        "version": created["task"]["version"], "status": "in_progress",
    })
    log_id = student.client.request("POST", path + "/logs", {
        "blocks": paragraph(TASK_LOG),
    }, status=201)["id"]
    event_ids = {event["kind"]: event["id"] for event in started["timeline"]}
    return task_id, log_id, event_ids


def journal_and_meeting(accounts, journal_day, meeting_day):
    advisor, student = accounts.advisor.client, accounts.student
    journal_path = f"journals/{student.id}/{journal_day}"
    [request] = student.client.request("POST", journal_path + "/requests", {
        "reason": "补录过去的实验",
    })["requests"]
    advisor.request("POST", journal_path + "/decision", {
        "requestId": request["id"], "approve": True,
    })
    saved = board["save_journal"](student, journal_day, paragraph(JOURNAL_BODY))
    assert saved["filled"] is True
    student.client.request("POST", journal_path + "/finish", {"revision": saved["revision"]})

    report = board["presentation"](accounts, student, meeting_day, "work", MEETING_TITLE,
                                   paragraph("组会中已保存的工作汇报"))
    present_path = f"presentations/{report['presentationId']}"
    score = advisor.request("GET", present_path)["score"]
    advisor.request("PUT", present_path + "/score", {"scoreVersion": score["version"], "score": 5})
    advisor.request("PUT", present_path + "/advisor-notes/me", {"content": MEETING_NOTE})
    return journal_path, report


def assert_private_projection(result):
    serialized = json.dumps(result, ensure_ascii=False)
    assert all(text not in serialized for text in (TASK_LOG, JOURNAL_BODY, MEETING_NOTE, '"score"')), result
    assert all(set(entry) == {"kind", "id", "date", "title", "source"} for entry in result["entries"]), result


def assert_stable_paging(actor, member, start, end, expected):
    offset = 0
    entries = []
    while offset is not None:
        page = history(actor, member, **{"from": start, "to": end, "limit": 1, "offset": offset})
        assert len(page["entries"]) == 1, page
        entries.extend(page["entries"])
        offset = page["nextOffset"]
        assert len(entries) <= len(expected), entries
        assert offset is None or offset == len(entries), page
    assert entries == expected
    assert len({entry["id"] for entry in entries}) == len(entries)


def assert_effective_sources(db, accounts):
    student = accounts.student
    advisor = accounts.advisor.client
    now = datetime.now(board["SHANGHAI"])
    past = now.date() - timedelta(days=3)
    future = now.date() + timedelta(days=1)
    effective = paragraph("已保存的汇报正文")
    presentation = board["presentation"]
    literature = presentation(accounts, student, past, "literature", "R04 有效文献汇报", effective)
    empty = presentation(accounts, student, past, "work", "R04 空排期")
    scheduled = presentation(accounts, student, future, "work", "R04 未来工作汇报", effective)
    excluded = {empty["presentationId"], scheduled["presentationId"]}
    if now.time() < time(23, 58):
        later = presentation(accounts, student, now.date(), "work", "R04 今日尚未开始", effective)
        meeting_id = UUID(later["meetingId"])
        held_at = datetime.combine(now.date(), time(23, 59, 59), now.tzinfo).isoformat()
        # The public scheduling API has no start time field, so set the legacy field in this lease.
        query(db, f"UPDATE labtrack.meeting SET held_at = '{held_at}' WHERE id = '{meeting_id}'")
        excluded.add(later["presentationId"])
        print("R04 HTTP: prepared same-day future meeting with saved content", flush=True)
    else:
        print("R04 HTTP: skipped same-day future meeting near Shanghai midnight", flush=True)
    records = {entry["id"]: entry for entry in history(advisor, student)["entries"]}
    assert excluded.isdisjoint(records), records
    assert records[literature["presentationId"]]["source"]["presentationKind"] == "literature"
    empty_journal = board["save_journal"](student, now.date(), paragraph("   "))
    assert empty_journal["filled"] is False
    assert all(entry["kind"] != "journal" for entry in history(advisor, student, **{
        "from": now.date(), "to": now.date(),
    })["entries"])


def test_r04(db, origin, accounts):
    advisor, student, successor = accounts.advisor.client, accounts.student, accounts.other
    today = date.fromisoformat(student.client.request("GET", "journals")["today"])
    journal_day = today - timedelta(days=2)
    meeting_day = today - timedelta(days=1)
    task_id, log_id, event_ids = task_with_log(accounts, HTTP_TITLE)
    task_path = f"tasks/{task_id}"
    log_href = f"/{task_path}#log-{log_id}"
    journal_path, report = journal_and_meeting(accounts, journal_day, meeting_day)
    window = {"from": journal_day, "to": today + timedelta(days=1)}

    before = history(student.client, student, **window)
    entries = {entry["id"]: entry for entry in before["entries"]}
    assert entries[log_id]["kind"] == "task_log"
    assert entries[log_id]["title"] == HTTP_TITLE
    assert entries[log_id]["source"] == {"taskId": task_id}
    for kind in ("created", "status_changed"):
        event = entries[event_ids[kind]]
        assert event["kind"] == "task_event"
        assert event["source"] == {"taskId": task_id, "eventKind": kind}
    assert before["entries"] == sorted(before["entries"], key=lambda entry: (
        -date.fromisoformat(entry["date"]).toordinal(), entry["id"],
    ))
    [journal] = history(advisor, student, **{"from": journal_day, "to": journal_day})["entries"]
    assert journal == entries[journal["id"]]
    assert journal["kind"] == "journal" and journal["date"] == journal_day.isoformat()
    assert journal["source"] == {"studentId": student.id}
    [meeting] = history(advisor, student, **{"from": meeting_day, "to": meeting_day})["entries"]
    assert meeting == entries[report["presentationId"]]
    assert meeting["kind"] == "presentation" and meeting["date"] == meeting_day.isoformat()
    assert meeting["source"] == {"meetingId": report["meetingId"], "presentationKind": "work"}
    assert_private_projection(before)
    assert_stable_paging(advisor, student, journal_day, today + timedelta(days=1), before["entries"])
    assert history(advisor, student, **{"to": journal_day - timedelta(days=1)}) == {
        "entries": [], "nextOffset": None, "overview": before["overview"],
    }
    for filters in ({"from": today, "to": journal_day}, {"limit": 0}, {"offset": -1}):
        advisor.request("GET", history_path(student) + "?" + urlencode(filters), status=422, code="INVALID_FIELDS")
    for person_id in (uuid4(), accounts.advisor.id):
        advisor.request("GET", f"people/{person_id}/research", status=404, code="NOT_FOUND")

    attachment = materials["fixture_pdf"]("r04-original")
    raw_request = materials["raw_request"]
    raw_body, _ = raw_request(student.client, "POST",
                              f"/api/file-owners/task/{task_id}/student_material/files?filename=r04-original.pdf",
                              201, attachment)
    file_path = f"/api/files/{json.loads(raw_body)['id']}"
    assert raw_request(student.client, "GET", file_path, 200)[0] == attachment
    original_task = advisor.request("GET", task_path)["task"]
    handed_off = advisor.request("POST", task_path + "/reassign", {
        "version": original_task["version"], "assigneeId": successor.id,
    })
    assert handed_off["task"]["assignee"]["id"] == successor.id
    assert handed_off["task"]["status"] == original_task["status"]
    reassigned = next(event for event in handed_off["timeline"] if event["kind"] == "reassigned")

    advisor_view = history(advisor, student, **window)
    own = history(student.client, student, **window)
    assert any(entry["id"] == log_id for entry in advisor_view["entries"])
    assert {event_ids["created"], event_ids["status_changed"]} <= {entry["id"] for entry in advisor_view["entries"]}
    assert all(entry["id"] != log_id for entry in own["entries"])
    assert {entry["id"] for entry in own["entries"]} == {journal["id"], meeting["id"]}
    assert all(secret not in json.dumps(own, ensure_ascii=False) for secret in (task_id, log_id, HTTP_TITLE, log_href))
    assert_private_projection(advisor_view)
    assert history(accounts.peer.client, student, **window) == advisor_view
    successor_view = history(successor.client, successor, **window)
    assert {entry["id"] for entry in successor_view["entries"]} == {reassigned["id"]}

    student.client.request("GET", task_path, status=404, code="NOT_FOUND")
    student.client.request("GET", task_path + "/materials", status=404, code="NOT_FOUND")
    student.client.request("GET", f"{task_path}/logs/{log_id}/versions", status=404, code="NOT_FOUND")
    raw_request(student.client, "GET", file_path, 404, code="NOT_FOUND")
    assert raw_request(successor.client, "GET", file_path, 200)[0] == attachment
    [preserved_log] = successor.client.request("GET", task_path + "/materials")["logs"]
    assert preserved_log["id"] == log_id and preserved_log["author"]["id"] == student.id

    endpoint = history_path(student)
    board["Client"](origin).request("GET", endpoint, status=401, code="UNAUTHENTICATED")
    for actor in (successor.client, accounts.admin):
        denial = actor.request("GET", endpoint, status=403, code="FORBIDDEN")
        assert all(secret not in json.dumps(denial, ensure_ascii=False) for secret in (task_id, HTTP_TITLE, JOURNAL_BODY))
        activity = actor.request("GET", f"people/{student.id}/activity")
        assert meeting["id"] in {entry["id"] for entry in activity["entries"]}, activity
    successor.client.request("GET", journal_path, status=404, code="NOT_FOUND")
    accounts.admin.request("GET", journal_path, status=403, code="FORBIDDEN")

    peer = accounts.peer.client
    peer.request("POST", "session/impersonation", {"targetAccountId": successor.account_id})
    try:
        session = peer.request("GET", "session")
        assert session["real"]["kind"] == "advisor" and session["effective"]["personId"] == successor.id
        peer.request("GET", endpoint, status=403, code="FORBIDDEN")
        assert history(peer, successor, **window) == successor_view
    finally:
        peer.request("DELETE", "session/impersonation")
    assert history(peer, student, **window) == advisor_view
    assert_effective_sources(db, accounts)
    print("R04 HTTP: inclusive dates, stable paging, original ownership, current task/log/file access, private history and effective identity", flush=True)

    return prepare_browser(accounts, journal_day, report)


def prepare_browser(accounts, journal_day, report):
    task_id, log_id, events = task_with_log(accounts, BROWSER_TITLE)
    return {
        "studentId": accounts.student.id,
        "studentName": accounts.student.person["name"],
        "successorId": accounts.other.id,
        "successorName": accounts.other.person["name"],
        "taskId": task_id,
        "taskTitle": BROWSER_TITLE,
        "taskLog": TASK_LOG,
        "logId": log_id,
        "eventId": events["status_changed"],
        "journalDay": journal_day.isoformat(),
        "journalBody": JOURNAL_BODY,
        "meetingDate": report["date"],
        "meetingTitle": MEETING_TITLE,
        "presentationId": report["presentationId"],
    }
