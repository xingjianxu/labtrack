"""Verify weekly review and its authorization in a fresh test lease."""

from datetime import date, datetime, timedelta
import json
from pathlib import Path
import runpy
from urllib.parse import urlencode
from uuid import UUID, uuid4

from host_db import query


EXPECTED_MIGRATION = 40
MISSING = {"status": 404, "code": "NOT_FOUND"}
FORBIDDEN = {"status": 403, "code": "FORBIDDEN"}
STALE = {"status": 409, "code": "STALE_VERSION"}
REPORTS = runpy.run_path(str(Path(__file__).with_name("r11.py")))
(
    add_collaborator, add_log, assert_absent, backdate_task, backdate_topic, create_task, create_topic,
    earlier_membership, raw_request, task_path, upload, week_of, write_race,
) = (
    REPORTS[name] for name in (
        "add_collaborator", "add_log", "assert_absent", "backdate_task", "backdate_topic", "create_task",
        "create_topic", "earlier_membership", "raw_request", "task_path", "upload", "week_of", "write_race",
    )
)

SUMMARY = "R13 私人总结：测量方法已复核"
MAIN = "R13 主课题结论：第一批样本可以对照"
INDEPENDENT = "R13 独立结论：筛选流程已稳定"
FEEDBACK = "R13 私密反馈：请对照记录确认样本来源"
MOVE_REASON = "R13 纠正归属：这组样本实际属于交叉验证课题"
INVALID_REASON = "R13 纠正有效性：目前缺少盲测对照"
SOURCE_TITLE = "R13 私有任务：制备对照样本"
SOURCE_LOG = "R13 私有任务日志：样本配方和处理时长"
FOLLOW_UP_TITLE = "R13 跟进：重复随机抽样"
BROWSER_SUMMARY = "R13 浏览器周报：首位学生的试验观察"
BROWSER_NEXT_SUMMARY = "R13 浏览器周报：下一位学生已补齐数据"
BROWSER_CONCLUSION = "R13 浏览器结论：确认芯片批次差异"
BROWSER_CONFIRM_TITLE = "R13 浏览器需要确认的自建任务"
BROWSER_ACCEPT_TITLE = "R13 浏览器已确认且待验收的任务"
BROWSER_SECOND_PENDING_TITLE = "R13 浏览器第二项需要确认的任务"
MEMBER_ASSIGNMENT_TITLE = "R13 交办给协作成员：复查空白对照"
MEMBER_ASSIGNMENT_FEEDBACK = "R13 协作交办前的私密反馈：原记录仍待核查"
REVOCATION_CONCLUSION = "R13 退出协作课题后仍能查到的本人实验结论"
TASK_ONLY_CONCLUSION = "R13 仅引用任务的结论：标记出现渐进漂移"


def report_path(student, week):
    return f"reports/{student.id}/{week}"


def listing(actor, week, student=None, **expectation):
    filters = {"weekStart": week}
    if student:
        filters["studentId"] = student.id
    return actor.request("GET", "reports?" + urlencode(filters), **expectation)


def submit_report(member, week, **fields):
    path = report_path(member, week)
    draft = member.client.request("GET", path)
    fields.setdefault("summary", SUMMARY)
    if not fields.get("progress"):
        fields["noProgressReason"] = "本周尚无新增结论"
    return member.client.request("POST", path + "/submit", {
        "version": draft["version"], "nextPlanReason": "下周暂无安排", **fields,
    })


def revise(actor, path, version, **fields):
    return actor.request("POST", path + "/revisions", {"version": version, **fields})


def progress_path(member, start, end=None, topic=None):
    filters = {"from": start, "to": end or start}
    if topic:
        filters["topicId"] = topic["id"]
    return f"people/{member.id}/progress?" + urlencode(filters)


def effective(actor, member, start, end=None, topic=None):
    data = actor.request("GET", progress_path(member, start, end, topic))
    assert isinstance(data, list) and all(item["valid"] for item in data)
    indexed = {item["id"]: item for item in data}
    assert len(indexed) == len(data), "the effective progress list counted a repeated reference"
    return indexed


def note_ids(actor):
    return {item["id"] for item in actor.request("GET", "notifications")["items"]}


def new_notices(actor, previous):
    return [item for item in actor.request("GET", "notifications")["items"] if item["id"] not in previous]


def prepare_old_report(db, accounts, old):
    member = accounts.student
    advisor = accounts.advisor.client
    original = create_topic(advisor, member, "R13 原主课题")
    changed = create_topic(advisor, member, "R13 交叉验证课题")
    for topic in (original, changed):
        backdate_topic(db, topic, old - timedelta(days=7))

    task = create_task(advisor, member, SOURCE_TITLE, topicId=original["id"])
    student_file = upload(member.client, task, "student_material", "r13-private-student")
    advisor_file = upload(advisor, task, "advisor_reference", "r13-private-advisor")
    evidence = add_log(member.client, task, SOURCE_LOG, [student_file[0]])
    backdate_task(db, task, f"{old + timedelta(days=2)} 11:00:00+08")
    source = {"conclusion": MAIN, "sourceId": evidence["id"], "taskId": task["id"]}
    saved = submit_report(member, old, progress=[source, {"conclusion": INDEPENDENT}])
    main, independent = saved["progress"]
    assert (main["conclusion"], main["topicId"], main["sourceId"], main["weekStart"]) == (
        MAIN, original["id"], evidence["id"], str(old),
    )
    assert independent["conclusion"] == INDEPENDENT and independent["topicId"] is None
    return original, changed, task, evidence, (student_file, advisor_file), source, saved, main, independent


def check_read_and_feedback(accounts, path, old, report, progress_ids):
    member = accounts.student
    advisor, peer, student = accounts.advisor.client, accounts.peer.client, member.client
    version = {"version": report["version"]}
    for reviewer in (advisor, peer):
        detail = reviewer.request("GET", path)
        row, = listing(reviewer, old, member)["items"]
        assert detail["readAt"] is row["readAt"] is None
    confirmed = advisor.request("POST", path + "/read", version)
    assert confirmed["version"] == report["version"]
    assert datetime.fromisoformat(confirmed["readAt"]).utcoffset() is not None
    assert advisor.request("POST", path + "/read", version) == confirmed
    assert advisor.request("GET", path)["readAt"] == confirmed["readAt"]
    assert listing(advisor, old, member)["items"][0]["readAt"] == confirmed["readAt"]
    assert peer.request("GET", path)["readAt"] is None
    assert listing(peer, old, member)["items"][0]["readAt"] is None

    student.request("POST", path + "/read", version, **FORBIDDEN)
    student.request("POST", path + "/feedback", {**version, "body": FEEDBACK}, **FORBIDDEN)
    advisor.request("POST", path + "/feedback", {**version, "body": "  "}, status=422, code="INVALID_FIELDS")
    earlier = note_ids(student)
    feedback = advisor.request("POST", path + "/feedback", {**version, "body": FEEDBACK}, status=201)
    assert (feedback["version"], feedback["body"], feedback["advisorId"]) == (
        report["version"], FEEDBACK, accounts.advisor.id,
    )
    assert datetime.fromisoformat(feedback["createdAt"]).utcoffset() is not None
    student_report = student.request("GET", path)
    assert student_report["feedback"] == [feedback]
    assert student_report["progress"] == report["progress"]
    assert set(effective(advisor, member, old)) == progress_ids
    notice, = new_notices(student, earlier)
    assert notice["readAt"] is None
    assert_absent(notice, FEEDBACK, SUMMARY, MAIN)

    peer_read = peer.request("POST", path + "/read", version)
    assert peer_read["version"] == report["version"] and peer_read["readAt"]
    revised = revise(student, path, report["version"], summary=SUMMARY + "。已补充一处文字。")
    assert revised["version"] > report["version"]
    for reviewer in (advisor, peer):
        assert reviewer.request("GET", path)["readAt"] is None
        assert listing(reviewer, old, member)["items"][0]["readAt"] is None
        reviewer.request("POST", path + "/read", version, **STALE)
        reviewer.request("POST", path + "/feedback", {**version, "body": FEEDBACK}, **STALE)
        assert reviewer.request("GET", path)["readAt"] is None
    assert advisor.request("POST", path + "/read", {"version": revised["version"]})["readAt"]
    assert peer.request("GET", path)["readAt"] is None
    for reviewer, original_read in ((advisor, confirmed), (peer, peer_read)):
        old_report = reviewer.request("GET", f"{path}?version={report['version']}")
        assert old_report["readAt"] == original_read["readAt"]
        assert old_report["canReview"] is False
    return revised


def check_corrections(origin, accounts, path, old, original, changed, report, main, independent):
    member = accounts.student
    student, advisor, peer = member.client, accounts.advisor.client, accounts.peer.client
    info = f"progress/{main['id']}/corrections"
    assert main["valid"] and set(effective(advisor, member, old, topic=original)) == {main["id"]}
    assert effective(advisor, member, old, topic=changed) == {}
    move = {"version": main["version"], "reason": MOVE_REASON, "valid": True, "topicId": changed["id"]}
    student.request("POST", info, move, **FORBIDDEN)
    advisor.request("POST", info, {**move, "reason": " "}, status=422, code="INVALID_FIELDS")
    prior = note_ids(student)
    moved = advisor.request("POST", info, move)
    assert (moved["id"], moved["topicId"], moved["weekStart"], moved["conclusion"], moved["valid"]) == (
        main["id"], changed["id"], str(old), MAIN, True,
    )
    assert moved["version"] > main["version"]
    assert set(effective(advisor, member, old)) == {main["id"], independent["id"]}
    assert effective(advisor, member, old, topic=original) == {}
    assert set(effective(advisor, member, old, topic=changed)) == {main["id"]}
    assert new_notices(student, prior), "student did not receive the correction notice"
    peer.request("POST", info, move, **STALE)

    before_invalid = note_ids(student)
    invalidate = {"version": moved["version"], "reason": INVALID_REASON, "valid": False, "topicId": changed["id"]}
    attempts = write_race(origin, advisor, "POST", info, [invalidate, invalidate], (200, 409))
    assert sorted(status for status, _ in attempts) == [200, 409]
    invalidated, = [result for status, result in attempts if status == 200]
    rejected, = [result for status, result in attempts if status == 409]
    assert rejected["code"] == "STALE_VERSION"
    assert invalidated["version"] > moved["version"] and not invalidated["valid"]
    assert set(effective(advisor, member, old)) == {independent["id"]}
    assert set(effective(student, member, old)) == {independent["id"]}
    assert effective(advisor, member, old, topic=original) == effective(advisor, member, old, topic=changed) == {}
    notification, = new_notices(student, before_invalid)
    assert notification["readAt"] is None
    assert_absent(notification, INVALID_REASON, MOVE_REASON, MAIN, SUMMARY)
    current = student.request("GET", path)
    assert current["version"] == report["version"]
    revised_main, = [item for item in current["progress"] if item["id"] == main["id"]]
    for field in ("version", "valid", "topicId", "conclusion", "corrections"):
        assert revised_main[field] == invalidated[field]
    assert current["readAt"] is None
    assert advisor.request("GET", path)["readAt"] is not None
    assert peer.request("GET", path)["readAt"] is None
    return invalidated


def check_late_report(accounts, old, middle, original, changed, report, main, independent, source):
    member = accounts.student
    student, advisor = member.client, accounts.advisor.client
    old_path, late_path = report_path(member, old), report_path(member, middle)
    assert listing(advisor, middle, member)["items"][0]["missing"]
    extra = "R13 补交发现：对照容器空白值已查明"
    current = submit_report(member, middle, summary="R13 更早一周的补交和重复引用", progress=[
        {"id": main["id"]}, source, {"id": independent["id"]}, {**source, "conclusion": extra},
    ])
    assert current["weekStart"] == str(middle) and not current["missing"]
    repeated = {item["id"]: item for item in current["progress"]}
    assert len(repeated) == 3 and repeated[main["id"]]["valid"] is False
    assert all(item["weekStart"] == str(old) for item in repeated.values())
    added, = [item for item in repeated.values() if item["conclusion"] == extra]
    assert added["valid"] and added["topicId"] == original["id"]
    assert added["reportWeekStart"] == str(middle)
    assert effective(advisor, member, middle) == {}
    assert set(effective(advisor, member, old, middle)) == {independent["id"], added["id"]}
    assert set(effective(advisor, member, old + timedelta(days=3), old + timedelta(days=5))) == {
        independent["id"], added["id"],
    }
    assert set(effective(advisor, member, old, middle, original)) == {added["id"]}
    assert effective(advisor, member, old, middle, changed) == {}
    person_path = f"people/{member.id}/progress"
    assert advisor.request("GET", f"{person_path}?from={middle}") == []
    assert {row["id"] for row in advisor.request("GET", f"{person_path}?to={old}")} == {independent["id"], added["id"]}
    advisor.request("GET", f"{person_path}?from={middle}&to={old}", status=422, code="INVALID_FIELDS")

    omitted = revise(student, old_path, report["version"], progress=[{"id": independent["id"]}])
    assert {item["id"] for item in omitted["progress"]} == {independent["id"]}
    still_referenced, = [item for item in student.request("GET", late_path)["progress"] if item["id"] == main["id"]]
    assert still_referenced["valid"] is False
    advisor.request("POST", f"progress/{main['id']}/corrections", {
        "version": still_referenced["version"], "reason": "R13 尝试纠正已撤回的进展",
        "valid": True, "topicId": changed["id"],
    }, status=409, code="PROGRESS_WITHDRAWN")
    restored = revise(student, old_path, omitted["version"], progress=[source, {"id": independent["id"]}])
    restored_main, = [item for item in restored["progress"] if item["id"] == main["id"]]
    assert (restored_main["weekStart"], restored_main["conclusion"], restored_main["valid"]) == (str(old), MAIN, False)
    assert all(reason in str(restored_main["corrections"]) for reason in (MOVE_REASON, INVALID_REASON))
    assert set(effective(advisor, member, old, middle)) == {independent["id"], added["id"]}

    omitted_late = revise(student, late_path, current["version"], progress=[
        {"id": main["id"]}, {"id": independent["id"]},
    ])
    assert set(effective(advisor, member, old, middle)) == {independent["id"]}
    restored_late = revise(student, late_path, omitted_late["version"], progress=[
        {"id": main["id"]}, {"id": independent["id"]}, {**source, "conclusion": extra},
    ])
    assert {item["id"] for item in restored_late["progress"]} == set(repeated)
    assert effective(advisor, member, middle) == {}
    assert set(effective(advisor, member, old, middle)) == {independent["id"], added["id"]}
    return restored, added


def check_progress_events(db, member, week, original, changed, main, added):
    student_id = UUID(member.id)
    main_id, added_id = UUID(main["id"]), UUID(added["id"])
    events = json.loads(query(db, f"""
        SELECT coalesce(json_agg(json_build_object(
            'id', progress_id, 'week', week_start, 'kind', kind,
            'previousTopic', previous_topic_id, 'topic', topic_id,
            'previousValid', previous_valid, 'valid', valid
        ) ORDER BY occurred_at, version), '[]'::json)
        FROM labtrack.weekly_report_progress_change
        WHERE student_id = '{student_id}' AND progress_id IN ('{main_id}', '{added_id}')
    """))
    assert {event["week"] for event in events} == {str(week)}
    corrections = [event for event in events if event["id"] == str(main_id) and event["kind"] == "corrected"]
    assert [(event["previousTopic"], event["topic"], event["previousValid"], event["valid"])
            for event in corrections] == [
        (original["id"], changed["id"], True, True),
        (changed["id"], changed["id"], True, False),
    ]
    late_evidence = [event for event in events if event["id"] == str(added_id)]
    assert [event["kind"] for event in late_evidence] == ["submitted", "withdrawn", "restored"]


def check_history_and_privacy(db, accounts, old, first, latest, original, changed, task, evidence, files, main):
    member, collaborator = accounts.student, accounts.other
    advisor, student, other = accounts.advisor.client, member.client, collaborator.client
    path = report_path(member, old)
    old_url = f"{path}?version={first['version']}"
    historical = student.request("GET", old_url)
    original_main, = [item for item in historical["progress"] if item["id"] == main["id"]]
    assert (historical["summary"], original_main["conclusion"], original_main["topicId"]) == (
        SUMMARY, MAIN, original["id"],
    )
    assert original_main["valid"] and original_main["reportWeekStart"] == str(old)
    assert [item["body"] for item in historical["feedback"]] == [FEEDBACK]
    assert historical["canReview"] is historical["canCreateTask"] is False
    move, invalidate = original_main["corrections"]
    assert [(event["reason"], event["previousTopicId"], event["topicId"], event["previousValid"], event["valid"])
            for event in (move, invalidate)] == [
        (MOVE_REASON, original["id"], changed["id"], True, True),
        (INVALID_REASON, changed["id"], changed["id"], True, False),
    ]
    for event in (move, invalidate):
        assert event["weekStart"] == str(old) and event["advisorId"] == accounts.advisor.id
        assert datetime.fromisoformat(event["createdAt"]).utcoffset() is not None

    add_collaborator(advisor, changed, collaborator)
    assignment = {"requestId": str(uuid4()), "version": latest["version"], "title": FOLLOW_UP_TITLE, "topicId": changed["id"]}
    advisor.request("POST", path + "/tasks", {**assignment, "version": first["version"]}, **STALE)
    student.request("POST", path + "/tasks", assignment, **FORBIDDEN)
    advisor.request("POST", path + "/tasks", {**assignment, "title": " "}, status=422, code="INVALID_FIELDS")
    assert advisor.request("GET", path)["followUpTasks"] == []
    created = advisor.request("POST", path + "/tasks", assignment, status=201)
    follow_up = created["task"]
    retried = advisor.request("POST", path + "/tasks", assignment, status=201)
    assert retried == created
    advisor.request("POST", path + "/tasks", {**assignment, "title": "另一个命令"},
                    status=409, code="REPORT_TASK_REQUEST_REUSED")
    assert query(db, f"""SELECT count(*) FROM labtrack.audit_event WHERE action='weekly_report_create_task'
                     AND details->>'taskId'='{follow_up["id"]}'""") == "1"
    assert query(db, f"""SELECT count(*) FROM labtrack.weekly_report_task
                     WHERE request_id='{assignment["requestId"]}'""") == "1"
    assert query(db, f"""SELECT count(*) = count(DISTINCT recipient_account_id) AND count(*) >= 1
                     FROM labtrack.notification WHERE source_id='{follow_up["id"]}'""") == "t"
    assert (follow_up["assignee"]["id"], follow_up["topicId"], follow_up["status"], follow_up["confirmation"]) == (
        member.id, changed["id"], "not_started", "confirmed",
    )
    assert follow_up["description"] == follow_up["expectedOutcome"] == ""
    assert created["timeline"][0]["actor"]["id"] == accounts.advisor.id
    for viewer in (student, advisor, accounts.peer.client):
        assert viewer.request("GET", path)["followUpTasks"] == [{"id": follow_up["id"], "title": FOLLOW_UP_TITLE}]
        assert viewer.request("GET", old_url)["followUpTasks"] == []

    private = [SUMMARY, MAIN, FEEDBACK, MOVE_REASON, INVALID_REASON, SOURCE_TITLE, SOURCE_LOG, path,
               evidence["id"], main["id"], *(file_path for file_path, _ in files)]
    assert other.request("GET", task_path(follow_up))["task"]["title"] == FOLLOW_UP_TITLE
    assert_absent(other.request("GET", task_path(follow_up)), *private)
    assert_absent(other.request("GET", "tasks"), *private)
    assert_absent(other.request("GET", "notifications"), *private)
    for actor, denial in ((other, MISSING), (accounts.admin, FORBIDDEN), (accounts.secretary.client, FORBIDDEN)):
        for url in (path, old_url, progress_path(member, old)):
            assert_absent(actor.request("GET", url, **denial), *private)
        for url, body in (
            (path + "/read", {"version": latest["version"]}),
            (path + "/feedback", {"version": latest["version"], "body": "R13 越权反馈"}),
            (path + "/tasks", assignment),
            (f"progress/{main['id']}/corrections", {
                "version": invalidate["version"], "reason": "R13 越权纠正", "valid": True, "topicId": None,
            }),
        ):
            assert_absent(actor.request("POST", url, body, status=(403, 404)), *private)
    admin = accounts.admin
    admin.request("POST", "session/impersonation", {"targetAccountId": collaborator.account_id})
    try:
        assert_absent(admin.request("GET", old_url, **MISSING), *private)
        assert_absent(admin.request("GET", progress_path(member, old), **MISSING), *private)
        admin.request("POST", path + "/tasks", assignment, status=(403, 404))
    finally:
        admin.request("DELETE", "session/impersonation")

    for file_path, content in files:
        assert raw_request(student, "GET", file_path, 200)[0] == content
        raw_request(other, "GET", file_path, 404, code="NOT_FOUND")
    saved_task = advisor.request("GET", task_path(task))["task"]
    detached = advisor.request("POST", task_path(task) + "/topic", {
        "version": saved_task["version"], "topicId": None,
    })["task"]
    new_owner = advisor.request("POST", task_path(task) + "/reassign", {
        "version": detached["version"], "assigneeId": collaborator.id,
    })["task"]
    assert new_owner["assignee"]["id"] == collaborator.id
    for file_path, content in files:
        raw_request(student, "GET", file_path, 404, code="NOT_FOUND")
        assert raw_request(other, "GET", file_path, 200)[0] == content
    student.request("GET", f"{task_path(task)}/logs/{evidence['id']}/versions", **MISSING)
    for url in (old_url, path):
        clipped = student.request("GET", url)
        assert SUMMARY in clipped["summary"]
        assert_absent(clipped, task["id"], SOURCE_TITLE, SOURCE_LOG, evidence["id"],
                      *(file_path for file_path, _ in files))
    assert_absent(student.request("GET", progress_path(member, old)), task["id"], SOURCE_TITLE, SOURCE_LOG, evidence["id"])
    assert_absent(other.request("GET", old_url, **MISSING), SUMMARY, MAIN, FEEDBACK, MOVE_REASON)

    # Moving the assigned task out of the shared topic preserves the source for the mentor only.
    detached_follow_up = advisor.request("POST", task_path(follow_up) + "/topic", {
        "version": follow_up["version"], "topicId": None,
    })["task"]
    advisor.request("POST", task_path(follow_up) + "/reassign", {
        "version": detached_follow_up["version"], "assigneeId": collaborator.id,
    })
    assert student.request("GET", path)["followUpTasks"] == []
    assert advisor.request("GET", path)["followUpTasks"] == [{"id": follow_up["id"], "title": FOLLOW_UP_TITLE}]
    student.request("GET", task_path(follow_up), **MISSING)
    assert_absent(other.request("GET", task_path(follow_up)), *private)
    intentional = advisor.request("POST", path + "/tasks", {**assignment, "requestId": str(uuid4())}, status=201)
    assert intentional["task"]["id"] != follow_up["id"]
    print("R13 HTTP: shared task parent stays private, historical source and files honor current permissions", flush=True)



def check_collaborator_assignment(accounts, old, first_version, owned_topic):
    member, owner = accounts.student, accounts.other
    advisor, student, topic_owner = accounts.advisor.client, member.client, owner.client
    joined = create_topic(advisor, owner, "R13 周报学生仅为协作者的课题")
    unjoined = create_topic(advisor, owner, "R13 周报学生未参与的课题")
    paused = create_topic(advisor, member, "R13 暂停后不可交办的课题")
    add_collaborator(advisor, joined, member)
    candidates = f"people/{member.id}/task-topics"
    student.request("GET", candidates, **FORBIDDEN)
    topic_owner.request("GET", candidates, **FORBIDDEN)
    accounts.admin.request("GET", candidates, **FORBIDDEN)
    assert {"id": joined["id"], "title": joined["title"], "role": "collaborator"} in advisor.request("GET", candidates)
    paused = advisor.request("POST", f"topics/{paused['id']}/decision", {
        "version": paused["version"], "action": "pause",
    })
    assert joined["ownerId"] == owner.id and joined["state"] == "active" and paused["state"] == "paused"

    path = report_path(member, old)
    historical = f"{path}?version={first_version}"
    report = advisor.request("GET", path)
    assert report["canCreateTask"]
    options = {topic["id"]: topic["title"] for topic in report["taskTopics"]}
    assert options[joined["id"]] == joined["title"]
    assert options[owned_topic["id"]] == owned_topic["title"]
    assert unjoined["id"] not in options and paused["id"] not in options
    for actor, url in ((student, path), (student, historical), (advisor, historical)):
        other_view = actor.request("GET", url)
        assert other_view["canCreateTask"] is False and other_view["taskTopics"] == []

    feedback = advisor.request("POST", path + "/feedback", {
        "version": report["version"], "body": MEMBER_ASSIGNMENT_FEEDBACK,
    }, status=201)
    assert feedback in student.request("GET", path)["feedback"]
    assigned = advisor.request("POST", path + "/tasks", {
        "version": report["version"], "title": MEMBER_ASSIGNMENT_TITLE, "topicId": joined["id"],
    }, status=201)["task"]
    assert (assigned["assignee"]["id"], assigned["topicId"]) == (member.id, joined["id"])
    assert {"id": assigned["id"], "title": MEMBER_ASSIGNMENT_TITLE} in student.request("GET", path)["followUpTasks"]

    owner_task = topic_owner.request("GET", task_path(assigned))
    assert (owner_task["task"]["id"], owner_task["task"]["title"]) == (assigned["id"], MEMBER_ASSIGNMENT_TITLE)
    assert owner_task["task"]["description"] == owner_task["task"]["expectedOutcome"] == ""
    private = [path, SUMMARY, MAIN, FEEDBACK, MEMBER_ASSIGNMENT_FEEDBACK, str(feedback["id"])]
    for result in (owner_task, topic_owner.request("GET", "tasks"), topic_owner.request("GET", "notifications"),
                   topic_owner.request("GET", path, **MISSING), topic_owner.request("GET", historical, **MISSING)):
        assert_absent(result, *private)
    command = {"version": report["version"], "title": "交办后周报再修订", "requestId": str(uuid4())}
    old_task = advisor.request("POST", path + "/tasks", command, status=201)["task"]
    amended = revise(student, path, report["version"], summary="补充记录交办之后的发现")
    assert amended["version"] > report["version"]
    assert advisor.request("POST", path + "/tasks", command, status=201)["task"]["id"] == old_task["id"]
    advisor.request("POST", path + "/tasks", {**command, "requestId": str(uuid4())}, **STALE)
    print("R13 HTTP: advisor can select an active topic the student has joined, with no report access for its owner",
          flush=True)


def check_task_only_identity(accounts, week):
    member = accounts.other
    student, advisor = member.client, accounts.advisor.client
    path = report_path(member, week)
    original = create_topic(advisor, member, "R13 仅引用任务的原课题")
    changed = create_topic(advisor, member, "R13 同任务改归的新课题")
    task = create_task(advisor, member, "R13 无来源版本的进展任务", topicId=original["id"])
    report = student.request("GET", path)
    keep = [{"id": item["id"]} for item in report["progress"]]
    counted_before = set(effective(advisor, member, week))
    task_conclusion = {"taskId": task["id"], "conclusion": TASK_ONLY_CONCLUSION}
    recorded = revise(student, path, report["version"], progress=[*keep, task_conclusion])
    entry, = [item for item in recorded["progress"] if item["conclusion"] == TASK_ONLY_CONCLUSION]
    assert (entry["taskId"], entry["topicId"], entry["sourceKind"], entry["valid"]) == (
        task["id"], original["id"], "report", True,
    )
    assert set(effective(advisor, member, week, topic=original)) == {entry["id"]}
    reason = "R13 仅引用任务的进展缺少有效复核"
    invalidated = advisor.request("POST", f"progress/{entry['id']}/corrections", {
        "version": entry["version"], "reason": reason, "valid": False, "topicId": original["id"],
    })
    assert invalidated["valid"] is False
    assert set(effective(advisor, member, week)) == counted_before

    for target in (None, changed["id"]):
        task = advisor.request("POST", task_path(task) + "/topic", {
            "version": task["version"], "topicId": target,
        })["task"]
        assert task["topicId"] == target
        recorded = revise(student, path, recorded["version"], progress=[*keep, task_conclusion])
        repeated, = [item for item in recorded["progress"] if item["conclusion"] == TASK_ONLY_CONCLUSION]
        assert (repeated["id"], repeated["topicId"], repeated["valid"], repeated["version"]) == (
            entry["id"], original["id"], False, invalidated["version"],
        ), "changing the task topic revived a previously corrected conclusion"
        assert repeated["corrections"][0]["reason"] == reason
        assert set(effective(advisor, member, week)) == counted_before
        assert effective(advisor, member, week, topic=changed) == {}

    withdrawn = revise(student, path, recorded["version"], progress=keep)
    assert entry["id"] not in {item["id"] for item in withdrawn["progress"]}
    restored = revise(student, path, withdrawn["version"], progress=[*keep, task_conclusion])
    recovered, = [item for item in restored["progress"] if item["conclusion"] == TASK_ONLY_CONCLUSION]
    assert (recovered["id"], recovered["topicId"], recovered["valid"], recovered["version"]) == (
        entry["id"], original["id"], False, invalidated["version"] + 2,
    )
    assert recovered["corrections"][0]["reason"] == reason
    assert set(effective(advisor, member, week)) == counted_before
    assert effective(advisor, member, week, topic=original) == effective(advisor, member, week, topic=changed) == {}
    print("R13 HTTP: a task-only conclusion retains its identity and invalid correction after topic changes", flush=True)


def prepare_browser(accounts, current):
    member = accounts.student
    student, advisor = member.client, accounts.advisor.client
    pending = student.request("POST", "tasks", {"title": BROWSER_CONFIRM_TITLE}, status=201)["task"]
    pending = student.request("POST", task_path(pending) + "/status", {
        "version": pending["version"], "status": "pending_review",
    })["task"]
    second_pending = student.request("POST", "tasks", {"title": BROWSER_SECOND_PENDING_TITLE}, status=201)["task"]
    accept = advisor.request("POST", "tasks", {"assigneeId": member.id, "title": BROWSER_ACCEPT_TITLE},
                             status=201)["task"]
    accept = student.request("POST", task_path(accept) + "/status", {
        "version": accept["version"], "status": "pending_review",
    })["task"]
    other = accounts.other
    topic = create_topic(advisor, other, "R13 浏览器由另一位学生负责的协作课题")
    assert topic["ownerId"] == other.id
    add_collaborator(advisor, topic, member)
    first = submit_report(member, current, summary=BROWSER_SUMMARY, progress=[
        {"conclusion": BROWSER_CONCLUSION, "topicId": topic["id"]},
    ])
    original = create_topic(advisor, other, "R13 阅报纠正前的原课题")
    revocable = create_topic(advisor, member, "R13 退出后不可显示的协作课题")
    add_collaborator(advisor, revocable, other)
    next_report = submit_report(other, current, summary=BROWSER_NEXT_SUMMARY, progress=[
        {"conclusion": REVOCATION_CONCLUSION, "topicId": original["id"]},
    ])
    submitted = [row["studentId"] for row in listing(advisor, current)["items"] if row["state"] == "submitted"]
    assert submitted == [member.id, other.id]
    return {
        "path": "/" + report_path(member, current), "nextPath": "/" + report_path(other, current),
        "studentId": member.id, "week": str(current), "version": first["version"],
        "summary": BROWSER_SUMMARY, "nextSummary": BROWSER_NEXT_SUMMARY, "conclusion": BROWSER_CONCLUSION,
        "progressId": first["progress"][0]["id"], "sharedTopic": {"id": topic["id"], "title": topic["title"]},
        "pendingTasks": [{"id": task["id"], "title": task["title"]} for task in (pending, second_pending)],
        "acceptTask": {"id": accept["id"], "title": accept["title"]},
        "revocation": {
            "studentId": other.id, "version": next_report["version"],
            "conclusion": REVOCATION_CONCLUSION,
            "progressId": next_report["progress"][0]["id"],
            "original": {"id": original["id"], "title": original["title"]},
            "target": {"id": revocable["id"], "title": revocable["title"]},
        },
    }


def test_r13(db, origin, accounts):
    member = accounts.student
    student, advisor = member.client, accounts.advisor.client
    current = week_of(date.fromisoformat(student.request("GET", "journals")["today"]))
    old, middle = current - timedelta(days=14), current - timedelta(days=7)
    start = old - timedelta(days=7)
    query(db, f"UPDATE labtrack.weekly_report_settings SET enabled_at = '{start} 10:00:00+08'::timestamptz")
    earlier_membership(db, member, start)
    # The roster follows enrollment and name. Give its two submitted reports a predictable order.
    for person, month in ((member, "2026-09"), (accounts.other, "2025-09")):
        target = f"people/{person.id}"
        record = accounts.admin.request("GET", target)
        accounts.admin.request("PATCH", target, {"version": record["version"], "enrollmentMonth": month})

    draft_path = report_path(member, current)
    draft_version = student.request("GET", draft_path)["version"]
    advisor_draft = advisor.request("GET", draft_path)
    assert advisor_draft["canCreateTask"] is False and advisor_draft["taskTopics"] == []
    for name, body in (("read", {}), ("feedback", {"body": FEEDBACK}), ("tasks", {"title": FOLLOW_UP_TITLE})):
        advisor.request("POST", draft_path + "/" + name, {"version": draft_version, **body},
                        status=409, code="REPORT_DRAFT")

    original, changed, task, evidence, files, source, first, main, independent = prepare_old_report(db, accounts, old)
    path = report_path(member, old)
    revised = check_read_and_feedback(accounts, path, old, first, {main["id"], independent["id"]})
    invalidated = check_corrections(origin, accounts, path, old, original, changed, revised, main, independent)
    latest, added = check_late_report(accounts, old, middle, original, changed, revised, invalidated, independent, source)
    check_progress_events(db, member, old, original, changed, invalidated, added)
    print("R13 HTTP: per-revision reads, private feedback, one concurrent correction, and actual-week progress", flush=True)
    check_history_and_privacy(db, accounts, old, first, latest, original, changed, task, evidence, files, main)
    check_collaborator_assignment(accounts, old, first["version"], changed)
    browser = prepare_browser(accounts, current)
    check_task_only_identity(accounts, current)
    return browser
