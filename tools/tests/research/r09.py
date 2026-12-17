"""Verify retirement of private guidance and task discussion on a leased instance."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import json
import os
from pathlib import Path
import runpy
from time import monotonic, sleep
from uuid import UUID, uuid4

from host_db import query

TOOLS = Path(__file__).resolve().parents[2]
MATERIALS = runpy.run_path(str(TOOLS / "test-task-materials"))
document = MATERIALS["document"]
raw_request = MATERIALS["raw_request"]
EXPECTED_MIGRATION = 45
PREVIOUS_MIGRATION = 44

JOURNAL_TEXT = "R09 保留在实验日志中的样品校准过程"
TASK_LOG = "R09 保留在公开任务材料中的进度日志"
SUMMARY = "R09 已提交周报保留的研究总结"
REVISED_SUMMARY = "R09 周报修订补充了样品校准结果"
MEETING_NOTE = "R09 组会记录保留的独立复查说明"
EXCERPT = "空白样读数与预期相符"
GUIDANCE_QUESTION = f"R09 下线前的私密指导原文：{EXCERPT}"
GUIDANCE_REPLY = "R09 下线前导师的私密指导回复"
GUIDANCE_DECISION = "R09 下线前的指导处理决定"
GUIDANCE_RESULT = "R09 下线前的指导处理结论"
DISCUSSION_TEXT = "R09 下线前的已发布普通讨论"
FILE_NAME = "r09-preserved-task.pdf"
AUTH_LOCK = 21484866324747336
WRITER_READY = 3120045

# The runner loads the suite before starting either version of the server.
file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
file_policies["task.student_material"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)


def task_and_journal(accounts, member, title):
    advisor, student = accounts.advisor.client, member.client
    today = date.fromisoformat(student.request("GET", "journals")["today"])
    week = today - timedelta(days=today.weekday())
    profile = f"people/{member.id}"
    person = accounts.admin.request("GET", profile)
    accounts.admin.request("PATCH", profile, {"version": person["version"], "advisorId": accounts.advisor.id})

    task = advisor.request("POST", "tasks", {"assigneeId": member.id, "title": title}, status=201)["task"]
    task_path = f"tasks/{task['id']}"
    student.request("POST", task_path + "/status", {"version": task["version"], "status": "in_progress"})
    student.request("POST", task_path + "/logs", {"blocks": document(TASK_LOG)}, status=201)

    journal_path = f"journals/{member.id}/{today}"
    journal = student.request("GET", journal_path)
    journal = student.request("PUT", journal_path, {"revision": journal["revision"], "blocks": document(JOURNAL_TEXT)})
    student.request("PUT", journal_path + "/tasks", {"revision": journal["revision"], "taskIds": [task["id"]]})
    student.request("POST", "weekly-items", {"weekStart": str(week), "goal": "R09 保留的周计划",
                                             "taskId": task["id"]}, status=201)
    return today, week, task, task_path, journal_path


def submit_report(member, week):
    endpoint = f"reports/{member.id}/{week}"
    actor = member.client
    draft = actor.request("GET", endpoint)
    submitted = actor.request("POST", endpoint + "/submit", {
        "version": draft["version"], "summary": SUMMARY,
        "progress": [{"conclusion": "R09 空白样的读数波动处于允许区间"}],
        "nextPlanReason": "等待样品到货后安排补测",
    })
    latest = actor.request("POST", endpoint + "/revisions", {
        "version": submitted["version"], "summary": REVISED_SUMMARY,
    })
    older = actor.request("GET", f"{endpoint}?version={submitted['version']}")
    assert older["summary"] == SUMMARY and latest["summary"] == REVISED_SUMMARY
    assert older["journals"] and older["tasks"] and older["items"] and older["progress"]
    return endpoint, older, latest


def meeting(accounts, member, day, title):
    advisor, student = accounts.advisor.client, member.client
    agenda = advisor.request("POST", "meetings", {
        "heldDate": str(day), "title": title, "attendeeIds": [accounts.advisor.id],
    }, status=201)
    [presentation] = advisor.request("POST", f"meetings/{agenda['id']}/presentations", {
        "presenterId": member.id, "kind": "work",
    }, status=201)["presentations"]
    endpoint = f"presentations/{presentation['id']}"
    current = student.request("GET", endpoint)
    student.request("PUT", endpoint + "/body", {"version": current["version"], "blocks": document("R09 工作汇报正文")})
    return agenda["id"], presentation["id"]


def follow_up(task, day):
    return {"requestId": str(uuid4()), "decision": "follow_up", "taskId": task["id"],
            "note": MEETING_NOTE, "reviewOn": str(day + timedelta(days=7))}


def assert_removed_endpoints(actor, task_path, guidance_id):
    thread = f"guidance/{guidance_id}"
    for method, path, body in (
        ("GET", f"guidance?taskId={task_path.split('/')[1]}", None),
        ("POST", "guidance", {"question": GUIDANCE_QUESTION}),
        ("PATCH", thread, {"version": 1, "state": "resolved", "result": GUIDANCE_RESULT}),
        ("POST", thread + "/replies", {"version": 1, "body": GUIDANCE_REPLY}),
        ("GET", task_path + "/discussion", None),
        ("POST", task_path + "/discussion", {"kind": "comment", "body": DISCUSSION_TEXT}),
    ):
        actor.request(method, path, body, status=404)


def audit_events(db):
    return json.loads(query(db, """
        SELECT COALESCE(jsonb_agg(to_jsonb(event) ORDER BY id), '[]'::jsonb)
        FROM labtrack.audit_event event
        WHERE action IN ('guidance.create', 'guidance.reply', 'guidance.update', 'task.discussion.post')
    """))


def assert_retired_storage(db):
    assert query(db, """
        SELECT count(*) FROM pg_tables
        WHERE schemaname = 'labtrack' AND tablename IN
            ('guidance', 'guidance_history', 'guidance_reply', 'task_discussion_post', 'task_discussion_preview')
    """) == "0"
    assert query(db, """
        SELECT count(*) FROM information_schema.columns
        WHERE table_schema = 'labtrack' AND table_name = 'meeting_decision' AND column_name = 'guidance_id'
    """) == "0"
    assert query(db, "SELECT count(*) FROM labtrack.notification WHERE source_kind = 'guidance'") == "0"
    assert query(db, """
        SELECT count(*) FROM labtrack.weekly_report_revision WHERE (snapshot -> 'aggregate') ? 'requests'
    """) == "0"


def late_legacy_write(db, member_id, week, guidance_id):
    """Hold an old writer open until the real startup migration requests a conflicting lock."""
    report_id, notice_id = uuid4(), uuid4()

    def write():
        return query(db, f"""
            BEGIN;
            SELECT pg_advisory_xact_lock_shared({AUTH_LOCK});
            LOCK TABLE labtrack.guidance IN ACCESS SHARE MODE;
            INSERT INTO labtrack.weekly_report (id, student_id, week_start, version, submitted)
            VALUES ('{report_id}', '{member_id}', DATE '{week}' - 7, 2, true);
            INSERT INTO labtrack.weekly_report_revision (report_id, version, is_revision, request, snapshot)
            SELECT '{report_id}', 2, false, revision.request, revision.snapshot
            FROM labtrack.weekly_report_revision revision JOIN labtrack.weekly_report report
              ON report.id = revision.report_id
            WHERE report.student_id = '{member_id}' AND report.week_start = '{week}'
            ORDER BY revision.version DESC LIMIT 1;
            INSERT INTO labtrack.notification (id, event_id, recipient_account_id, source_kind, source_id, message, created_at)
            SELECT '{notice_id}', '{notice_id}', recipient_account_id, source_kind, source_id, message, created_at
            FROM labtrack.notification
            WHERE source_kind = 'guidance' AND source_id = '{guidance_id}'
            ORDER BY id LIMIT 1;
            SELECT pg_advisory_xact_lock({WRITER_READY});
            DO $wait$
            DECLARE
                on_auth_lock boolean;
                deadline timestamptz := clock_timestamp() + interval '20 seconds';
            BEGIN
                LOOP
                    SELECT pending.locktype = 'advisory' AND pending.mode = 'ExclusiveLock'
                           AND pending.classid = {AUTH_LOCK >> 32} AND pending.objid = {AUTH_LOCK & 0xFFFFFFFF}
                           AND pending.objsubid = 1
                    INTO on_auth_lock
                    FROM pg_locks pending
                    WHERE NOT pending.granted AND pending.pid <> pg_backend_pid()
                      AND pg_backend_pid() = ANY(pg_blocking_pids(pending.pid))
                    LIMIT 1;
                    EXIT WHEN FOUND OR clock_timestamp() >= deadline;
                    PERFORM pg_sleep(0.05);
                END LOOP;
                PERFORM set_config('labtrack.r09_migration_wait', COALESCE(on_auth_lock::text, 'timeout'), true);
            END;
            $wait$;
            SELECT current_setting('labtrack.r09_migration_wait');
            COMMIT;
        """).splitlines()[-1]

    pool = ThreadPoolExecutor(max_workers=1)
    writer = pool.submit(write)
    pool.shutdown(wait=False)
    deadline = monotonic() + 10
    while query(db, f"""
        SELECT EXISTS (
            SELECT FROM pg_locks
            WHERE locktype = 'advisory' AND granted AND objsubid = 1 AND classid = 0 AND objid = {WRITER_READY}
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        )
    """) != "t":
        if writer.done():
            raise AssertionError(f"legacy writer left before the migration could start: {writer.result()}")
        assert monotonic() < deadline, "legacy writer did not reach the migration barrier"
        sleep(0.05)

    def verify():
        assert writer.result(timeout=5) == "true", "migration ran its cleanup before blocking the old writer"
        copied = json.loads(query(db, f"""
            SELECT snapshot FROM labtrack.weekly_report_revision WHERE report_id = '{report_id}' AND version = 2
        """))
        assert copied["content"]["summary"] == REVISED_SUMMARY
        assert "requests" not in copied["aggregate"]
        assert query(db, f"SELECT count(*) FROM labtrack.notification WHERE id = '{notice_id}'") == "0"
        print("Migration waited for the legacy writer and scrubbed its committed snapshot and notice", flush=True)

    return verify


def prepare_previous(db, _origin, accounts):
    member = accounts.other
    student, advisor = member.client, accounts.advisor.client
    today, week, task, task_path, journal_path = task_and_journal(accounts, member, "R09 升级前已有材料的任务")
    task_id = task["id"]
    pdf = MATERIALS["fixture_pdf"](FILE_NAME)
    body, _ = raw_request(student, "POST",
                          f"/api/file-owners/task/{task_id}/student_material/files?filename={FILE_NAME}", 201, pdf)
    file_path = f"/api/files/{json.loads(body)['id']}"

    thread = student.request("POST", "guidance", {
        "question": GUIDANCE_QUESTION, "taskId": task_id, "journalDate": str(today),
    }, status=201)
    guidance_id = str(UUID(thread["id"]))
    guidance_path = f"guidance/{guidance_id}"
    reply = advisor.request("POST", guidance_path + "/replies",
                            {"version": thread["version"], "body": GUIDANCE_REPLY}, status=201)
    following = advisor.request("PATCH", guidance_path, {
        "version": reply["version"], "state": "following", "reviewOn": str(today + timedelta(days=7)),
        "decision": GUIDANCE_DECISION,
    })

    discussion_path = task_path + "/discussion"
    comment = advisor.request("POST", discussion_path, {"kind": "comment", "body": DISCUSSION_TEXT}, status=201)
    preview = student.request("POST", discussion_path, {
        "kind": "excerpt_preview", "source": {"kind": "guidance", "id": guidance_id, "field": "question"},
        "body": EXCERPT,
    })
    posted = student.request("POST", discussion_path, {
        "kind": "excerpt_confirm", "previewId": preview["previewId"],
    }, status=201)
    pending = student.request("POST", discussion_path, {
        "kind": "excerpt_preview", "source": {"kind": "journal", "date": str(today)}, "body": JOURNAL_TEXT,
    })
    assert student.request("GET", discussion_path)["items"] == [comment, posted]
    assert posted["body"] == EXCERPT and pending["body"] == JOURNAL_TEXT
    pending_id = UUID(pending["previewId"])
    assert query(db, f"SELECT consumed_at IS NULL FROM labtrack.task_discussion_preview WHERE id = '{pending_id}'") == "t"

    report_path, older, latest = submit_report(member, week)
    assert all(report["requests"][0]["question"] == GUIDANCE_QUESTION for report in (older, latest))
    member_id = UUID(member.id)

    def stored_revisions():
        return json.loads(query(db, f"""
            SELECT jsonb_agg(to_jsonb(revision) ORDER BY revision.version)
            FROM labtrack.weekly_report_revision revision JOIN labtrack.weekly_report report
              ON report.id = revision.report_id
            WHERE report.student_id = '{member_id}' AND report.week_start = '{week}'
        """))

    snapshots = stored_revisions()
    assert len(snapshots) == 2
    for revision in snapshots:
        [request] = revision["snapshot"]["aggregate"].pop("requests")
        assert request["id"] == guidance_id and request["question"] == GUIDANCE_QUESTION

    _, presentation = meeting(accounts, member, today, "R09 升级前的组会")
    decisions = f"presentations/{presentation}/decisions"
    recap_path = f"presentations/{presentation}/research-recap"
    recap = student.request("GET", recap_path)
    assert any(request["id"] == guidance_id for request in recap.pop("requests"))
    linked = advisor.request("POST", decisions, {**follow_up(task, today), "guidanceId": guidance_id}, status=201)
    replay_command = follow_up(task, today)
    unlinked = advisor.request("POST", decisions, replay_command, status=201)
    assert linked.pop("guidanceId") == guidance_id and unlinked.pop("guidanceId") is None

    resolved = student.request("PATCH", guidance_path, {
        "version": following["version"], "state": "resolved", "result": GUIDANCE_RESULT,
    })
    assert resolved["history"][-1]["result"] == GUIDANCE_RESULT and resolved["replies"][0]["body"] == GUIDANCE_REPLY
    receipts = {actor: actor.request("GET", "notifications") for actor in (student, advisor)}
    for inbox in receipts.values():
        guidance_notifications = [row for row in inbox["items"] if row["source"] and row["source"]["kind"] == "guidance"]
        assert guidance_notifications, "the prior fixture needs visible guidance notifications"
        for row in guidance_notifications:
            inbox["items"].remove(row)
            if row["readAt"] is None:
                inbox["unreadCount"] -= 1

    audits = audit_events(db)
    assert len(audits) == 6 and any(event["details"].get("state") == "resolved" for event in audits)
    assert {event["details"]["postId"] for event in audits if event["action"] == "task.discussion.post"} == {
        comment["id"], posted["id"],
    }
    for event in audits:
        if event["action"].startswith("guidance."):
            event["target_id"] = None
            keys = ("replyId", "state", "version")
        else:
            keys = ("postId",)
        for key in keys:
            event["details"].pop(key, None)

    retained_paths = [task_path, task_path + "/materials", task_path + "/journal-links",
                      journal_path, journal_path + "/tasks", f"presentations/{presentation}"]
    retained = {path: student.request("GET", path) for path in retained_paths}
    verify_late_write = late_legacy_write(db, member_id, week, guidance_id)

    def verify():
        verify_late_write()
        assert_retired_storage(db)
        assert stored_revisions() == snapshots
        for path, saved in retained.items():
            assert student.request("GET", path) == saved, f"upgrade changed retained content at {path}"
        assert raw_request(student, "GET", file_path, 200)[0] == pdf
        raw_request(accounts.student.client, "GET", file_path, 404, code="NOT_FOUND")
        older.pop("requests")
        latest.pop("requests")
        assert student.request("GET", f"{report_path}?version={older['version']}") == older
        assert student.request("GET", report_path) == latest
        assert advisor.request("GET", decisions) == [linked, unlinked]
        assert advisor.request("POST", decisions, replay_command, status=200) == unlinked
        assert advisor.request("GET", decisions) == [linked, unlinked], "retry created a duplicate decision"
        assert student.request("GET", recap_path) == recap
        assert audit_events(db) == audits
        for actor, inbox in receipts.items():
            assert actor.request("GET", "notifications") == inbox
            assert_removed_endpoints(actor, task_path, guidance_id)
        profile = accounts.admin.request("GET", f"people/{member.id}")
        assert profile["advisorId"] == accounts.advisor.id

    return verify


def test_r09(db, _origin, accounts):
    member = accounts.student
    student, advisor = member.client, accounts.advisor.client
    today, week, task, task_path, _ = task_and_journal(accounts, member, "R09 保留的任务与进度日志")
    retired_id = str(uuid4())
    for actor in (student, advisor):
        assert_removed_endpoints(actor, task_path, retired_id)
    assert_retired_storage(db)

    _, _, submitted = submit_report(member, week)
    assert "requests" not in submitted
    meeting_title = "R09 保留的组会与跟进"
    meeting_id, presentation = meeting(accounts, member, today, meeting_title)
    decisions = f"presentations/{presentation}/decisions"
    command = follow_up(task, today)
    incomplete = {key: command[key] for key in ("decision", "taskId")}
    advisor.request("POST", decisions, {**incomplete, "requestId": str(uuid4())}, status=422, code="INVALID_FIELDS")
    advisor.request("POST", decisions, {**command, "guidanceId": retired_id}, status=422)
    saved = advisor.request("POST", decisions, command, status=201)
    assert saved["note"] == command["note"] and saved["reviewOn"] == command["reviewOn"]
    assert "guidanceId" not in saved and advisor.request("POST", decisions, command) == saved
    assert "requests" not in student.request("GET", f"presentations/{presentation}/research-recap")

    return {
        "studentId": member.id, "advisorName": accounts.advisor.person["name"], "retiredId": retired_id,
        "day": str(today), "week": str(week), "taskId": task["id"], "taskTitle": task["title"],
        "taskLog": TASK_LOG, "journalText": JOURNAL_TEXT, "reportSummary": REVISED_SUMMARY,
        "meetingId": meeting_id, "meetingTitle": meeting_title, "meetingNote": MEETING_NOTE,
    }
