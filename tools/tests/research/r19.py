"""Exercise the student research hub over the leased HTTP and browser entry points."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
from threading import Barrier
from urllib.parse import urlencode
from uuid import uuid4

from host_db import query


R02 = runpy.run_path(str(Path(__file__).with_name("r02.py")))
R08 = runpy.run_path(str(Path(__file__).with_name("r08.py")))
R13 = runpy.run_path(str(Path(__file__).with_name("r13.py")))
R18 = runpy.run_path(str(Path(__file__).with_name("r18.py")))
seed = R08["seed"]
document = R08["document"]
EXPECTED_MIGRATION = 44

# The runner imports this suite before starting the leased server.
policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
for purpose in ("student_material", "advisor_reference"):
    policies[f"task.{purpose}"] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(policies)

FORBIDDEN = {"status": 403, "code": "FORBIDDEN"}
MISSING = {"status": 404, "code": "NOT_FOUND"}
INVALID = {"status": 422, "code": "INVALID_FIELDS"}

MAIN_OLD = "R19 原生效学位论文题目"
MAIN_NEW = "R19 已批准的学位论文题目"
OWN_TITLE = "R19 从档案交办的任务"
OWN_PLAN = "R19 本周本人计划：清查基准数据"
OWN_PROGRESS = "R19 本人关键进展：测量偏差已经复核"
OWN_REPORT = "R19 仅本人和导师可读的周报全文"
OWN_FEEDBACK = "R19 仅本人和导师可读的周报反馈"
OWN_GUIDANCE = "R19 私人指导：核对尚未发表的样本"
OWN_GUIDANCE_DECISION = "R19 指导回复：下周提交盲测材料"
OWN_JOURNAL = "R19 只有日志作者和导师可读的实验记录"
OWN_COMMENT = "R19 只有日志作者和导师可读的日志留言"
INTERNAL_NOTE = "R19 导师独享的组会内部备注"
DECISION_NOTE = "R19 私人决定详细说明"
DECLINED_TASK = "R19 组会关联后未采纳的自建任务"
SHARED_TITLE = "R19 光谱交叉验证协作课题"
HISTORY_TITLE = "R19 加入前已完成的协作任务"
ONGOING_TITLE = "R19 加入后新增的协作任务"
OLD_REPORT_TITLE = "R19 已举行的工作汇报"


def ids(items):
    return {item["id"] for item in items}


def without(payload, *markers):
    serialized = json.dumps(payload, ensure_ascii=False)
    for marker in markers:
        assert marker not in serialized, f"意外披露受限标记 {marker!r}"


def profile_path(member, **filters):
    return f"people/{member.id}/research" + ("?" + urlencode(filters) if filters else "")


def profile(actor, member, filters=None, **expected):
    return actor.request("GET", profile_path(member, **(filters or {})), **expected)


def assign(advisor, member, title, **fields):
    return advisor.request("POST", "tasks", {
        "assigneeId": member.id, "title": title, **fields,
    }, status=201)["task"]


def revision_path(task, log):
    return R08["log_path"](task, log) + "/versions"


def check_task_material(actor, task, log, blocks_by_version, files):
    path = R08["task_path"](task)
    detail = actor.request("GET", path)
    assert detail["task"]["id"] == task["id"]
    assert detail["task"]["assignee"] == task["assignee"]
    assert detail["task"]["permissions"]["transitions"] == []
    materials = actor.request("GET", path + "/materials")
    assert log["id"] in ids(materials["logs"])
    assert not any(materials["permissions"].values())
    versions = actor.request("GET", revision_path(task, log))
    assert [version["version"] for version in versions] == list(range(1, len(blocks_by_version) + 1))
    assert [version["blocks"] for version in versions] == blocks_by_version
    assert all(version["author"]["id"] == task["assignee"]["id"] for version in versions)
    for file in files:
        R08["assert_download"](actor, file)


def prepare_collaboration(accounts):
    advisor, owner, reader, removable = accounts.advisor.client, accounts.student, accounts.other, accounts.third
    topic = R08["create_topic"](advisor, owner, SHARED_TITLE)
    historical, log, first, student_file, advisor_file, retired = R08["completed_materials"](
        advisor, owner, topic, HISTORY_TITLE, "r19-before-join",
    )
    for entrant in (reader, removable):
        profile(entrant.client, entrant, {"topicId": topic["id"]}, **MISSING)
        R08["change_members"](advisor, topic, "add", entrant)
    later = assign(advisor, owner, ONGOING_TITLE, topicId=topic["id"])
    R08["transition"](owner.client, later, "in_progress")
    blocks = document("R19 加入后保存的新任务日志")
    later_log = R08["add_log"](owner.client, later, blocks)
    later_student = R08["upload"](owner.client, later, "student_material", "r19-after-join-student")
    later_advisor = R08["upload"](advisor, later, "advisor_reference", "r19-after-join-advisor")
    fresh_earlier_attachment = R08["upload"](advisor, historical, "advisor_reference", "r19-later-on-completed")

    historical_files = [student_file, advisor_file, fresh_earlier_attachment]
    later_files = [later_student, later_advisor]
    for entrant in (reader, removable):
        visible = profile(entrant.client, entrant)
        assert visible["entries"] == []
        assert visible["overview"] == {
            "topics": [{"id": topic["id"], "title": SHARED_TITLE, "role": "collaborator", "state": "active"}],
            "upcoming": [], "weekItems": [], "feedback": [], "lastDecisions": [],
        }
        scoped = profile(entrant.client, entrant, {"topicId": topic["id"]})
        assert scoped == visible
        without(visible, historical["id"], later["id"], HISTORY_TITLE, ONGOING_TITLE)
        assert ids(entrant.client.request("GET", f"tasks?topicId={topic['id']}")) == {historical["id"], later["id"]}
        check_task_material(entrant.client, historical, log, [first, document(R08["SECOND_LOG"])],
                            [*historical_files, retired])
        check_task_material(entrant.client, later, later_log, [blocks], later_files)
    R08["assert_read_only"](advisor, reader.client, later, later_log, later_student, later_advisor)

    R08["change_members"](advisor, topic, "remove", removable)
    assert profile(removable.client, removable)["overview"]["topics"] == []
    profile(removable.client, removable, {"topicId": topic["id"]}, **MISSING)
    R08["assert_task_hidden"](removable.client, historical, log, [*historical_files, retired])
    R08["assert_task_hidden"](removable.client, later, later_log, later_files)
    print("R19 HTTP: 无任务成员与本人进展分离；历史和新增任务、日志版本与师生附件可读，退出后旧入口失权", flush=True)
    return topic, later, {
        "topic": {"id": topic["id"], "title": SHARED_TITLE},
        "historical": {
            "id": historical["id"], "title": historical["title"],
            "logId": log["id"], "currentLog": R08["SECOND_LOG"], "oldLog": R08["FIRST_LOG"],
            "files": [file_fixture(file) for file in historical_files],
        },
        "ongoing": {
            "id": later["id"], "title": later["title"], "logId": later_log["id"],
            "currentLog": "R19 加入后保存的新任务日志",
            "files": [file_fixture(file) for file in later_files],
        },
    }


def file_fixture(file):
    return {"url": file.url, "filename": file.filename, "sha256": sha256(file.payload).hexdigest()}


def prepare_personal(accounts, today, independent, main, shared):
    advisor, owner = accounts.advisor.client, accounts.student
    student = owner.client
    week = today - timedelta(days=today.weekday())
    plan = R13["REPORTS"]["create_plan"](student, week, independent, goal=OWN_PLAN)
    old_plan = R13["REPORTS"]["create_plan"](student, week - timedelta(days=7), goal="R19 前周计划")
    assert old_plan["id"] != plan["id"]
    journal_day = today - timedelta(days=2)
    journal_path = R13["REPORTS"]["write_journal"](accounts, owner, journal_day, OWN_JOURNAL, [shared])
    advisor.request("POST", journal_path + "/comments", {"text": OWN_COMMENT})
    report_path = R13["report_path"](owner, week)
    report = R13["submit_report"](owner, week, summary=OWN_REPORT,
                                  progress=[{"conclusion": OWN_PROGRESS, "topicId": main["id"]}])
    feedback = advisor.request("POST", report_path + "/feedback", {
        "version": report["version"], "body": OWN_FEEDBACK,
    }, status=201)
    guidance = advisor.request("POST", "guidance", {
        "studentId": owner.id, "taskId": shared["id"], "question": OWN_GUIDANCE,
        "decision": OWN_GUIDANCE_DECISION, "reviewOn": str(today + timedelta(days=2)),
    }, status=201)
    return {
        "plan": plan, "week": str(week), "progress": report["progress"][0]["id"], "feedback": feedback["id"],
        "guidance": guidance["id"], "journalDay": str(journal_day), "journalPath": journal_path,
        "reportPath": report_path,
    }


def prepare_decision(accounts, today, independent):
    advisor, owner = accounts.advisor.client, accounts.student
    report = R18["R16"]["presentation"](accounts, owner, today - timedelta(days=1), "work", OLD_REPORT_TITLE,
                                       body="R19 汇报正文：本次样本归档已核实")
    path = f"presentations/{report['presentationId']}"
    score = advisor.request("GET", path)["score"]
    assert advisor.request("PUT", path + "/score", {
        "scoreVersion": score["version"], "score": 5,
    })["score"]["value"] == 5
    advisor.request("PUT", path + "/advisor-notes/me", {"content": INTERNAL_NOTE})
    decision = R18["record"](advisor, report, {
        "requestId": str(uuid4()), "taskId": independent["id"], "decision": "link", "note": DECISION_NOTE,
    })
    task_path = R08["task_path"](independent)
    new_due = (today + timedelta(days=5)).isoformat()
    revised = advisor.request("PATCH", task_path, {
        "version": advisor.request("GET", task_path)["task"]["version"], "dueDate": new_due,
    })["task"]
    assert revised["dueDate"] == new_due
    current = R08["transition"](owner.client, independent, "in_progress")["task"]
    assert current["dueDate"] == new_due and current["status"] == "in_progress"
    assert advisor.request("GET", path)["score"]["value"] == 5
    return report, decision, current


def check_declined_task(accounts, report):
    advisor, member = accounts.advisor.client, accounts.student
    student = member.client
    r03 = R18["R03"]
    started = r03["status"](student, r03["create"](student, DECLINED_TASK), "in_progress")
    task = started["task"]
    original = R18["record"](advisor, report, R18["existing"](started, "link"))
    assert original["current"]["confirmation"] == "pending" and original["current"]["status"] == "in_progress"
    before = profile(student, member)["overview"]
    [upcoming] = [row for row in before["upcoming"] if row["id"] == task["id"]]
    [prior] = [row for row in before["lastDecisions"] if row["id"] == original["id"]]

    [declined] = r03["decide"](advisor, r03["item"](started, "decline", note="已有相同的对照工作"))
    assert declined["task"]["confirmation"] == "declined" and declined["task"]["status"] == "in_progress"
    for actor in (student, advisor):
        after = profile(actor, member)["overview"]
        assert task["id"] not in ids(after["upcoming"])
        [kept] = [row for row in after["lastDecisions"] if row["id"] == original["id"]]
        assert kept["taskId"] == task["id"] and kept["status"] == "in_progress"
        assert kept.get("confirmation") == "declined", (
            "决定保留原执行状态时也应投影当前未采纳，实际为 " + repr(kept.get("confirmation"))
        )
        assert kept == {**prior, "confirmation": "declined"}
    assert upcoming["confirmation"] == prior["confirmation"] == "pending"
    print("R19 HTTP: 自建任务开始后关联组会，导师不采纳后退出到期任务，原决定标明未采纳", flush=True)
    return {"id": task["id"], "title": task["title"]}


def check_filters(accounts, main, main_task, main_log, topic, personal):
    advisor, member = accounts.advisor.client, accounts.student
    request = R02["request_title"](member, MAIN_NEW)
    assert profile(member.client, member)["overview"]["topics"][0]["title"] == MAIN_OLD
    advisor.request("POST", request + "/decision", {"outcome": "approved"})
    after = profile(member.client, member)
    assert after["overview"]["topics"][0] == {"id": main["id"], "title": MAIN_NEW, "role": "main", "state": "active"}
    main_filter = {"topicId": main["id"], "kind": "task_log"}
    only_main_logs = profile(member.client, member, main_filter)
    assert [(row["id"], row["source"]) for row in only_main_logs["entries"]] == [(main_log["id"], {"taskId": main_task["id"]})]
    assert ids(only_main_logs["overview"]["upcoming"]) == {main_task["id"]}
    assert only_main_logs["overview"]["topics"] == after["overview"]["topics"]
    assert only_main_logs["overview"]["weekItems"] == only_main_logs["overview"]["lastDecisions"] == []

    [progress] = profile(member.client, member, {"topicId": main["id"], "kind": "progress"})["entries"]
    assert progress == {
        "id": personal["progress"], "title": OWN_PROGRESS, "kind": "progress", "date": personal["week"],
        "source": {"weekStart": personal["week"]},
    }
    [journal] = profile(member.client, member, {"topicId": topic["id"], "kind": "journal"})["entries"]
    assert journal["date"] == personal["journalDay"] and journal["source"] == {"studentId": member.id}
    [guidance] = profile(member.client, member, {"topicId": topic["id"], "kind": "guidance"})["entries"]
    assert guidance["source"] == {"guidanceId": personal["guidance"]}
    assert profile(member.client, member, {"topicId": str(uuid4())}, **MISSING)["code"] == "NOT_FOUND"
    for invalid in ({"topicId": "no-uuid"}, {"kind": "score"}, {"from": "9999-01-01", "to": "1900-01-01"}):
        profile(member.client, member, invalid, **INVALID)
    older = profile(member.client, member, {"to": "1900-01-01"})
    assert older["entries"] == [] and older["nextOffset"] is None and older["overview"] == after["overview"]


def check_privacy(origin, accounts, main, private_task, report, decision, personal):
    owner, reader = accounts.student, accounts.other
    advisor, admin = accounts.advisor.client, accounts.admin
    protected = (private_task["id"], private_task["title"], OWN_PLAN, OWN_PROGRESS, OWN_REPORT, OWN_FEEDBACK,
                 OWN_GUIDANCE, OWN_GUIDANCE_DECISION, OWN_JOURNAL, OWN_COMMENT, INTERNAL_NOTE, DECISION_NOTE,
                 decision["id"], personal["guidance"], personal["journalDay"], '"overview"', '"score"')
    fresh = R08["JOURNALS"]["identity"]["Client"](origin)
    profile(fresh, owner, status=401, code="UNAUTHENTICATED")
    for actor in (reader.client, admin, accounts.secretary.client):
        without(profile(actor, owner, **FORBIDDEN), *protected)
        public_path = f"people/{owner.id}"
        public = actor.request("GET", public_path)
        assert public["name"] == owner.person["name"]
        without(public, *protected)
        activity = actor.request("GET", public_path + "/activity")
        [public_report] = [row for row in activity["entries"] if row["id"] == report["presentationId"]]
        if actor is admin:
            # The legacy activity view still follows the group's task and meeting access rules.
            assert public_report["score"] == 5
            without(activity, *protected[2:-1])
        else:
            without(activity, *protected)
    for path, denial in (
        (personal["journalPath"], MISSING),
        (personal["journalPath"] + "/tasks", MISSING),
        (personal["reportPath"], MISSING),
        (f"guidance?id={personal['guidance']}", MISSING),
        (R08["task_path"](private_task), MISSING),
        (R18["decisions_path"](report), FORBIDDEN),
    ):
        without(reader.client.request("GET", path, **denial), *protected)
    assert reader.client.request("GET", R08["task_path"](private_task), **MISSING)["code"] == "NOT_FOUND"

    # Different effective actors fetch the same private address at the same time.
    barrier = Barrier(3, timeout=10)

    def simultaneous(actor, **expected):
        barrier.wait()
        return profile(actor, owner, **expected)

    admin.request("POST", "session/impersonation", {"targetAccountId": reader.account_id})
    try:
        assert admin.request("GET", "session")["effective"]["personId"] == reader.id
        owner_view = profile(owner.client, owner)
        with ThreadPoolExecutor(max_workers=3) as pool:
            permitted, own, refused = (
                pool.submit(simultaneous, advisor), pool.submit(simultaneous, owner.client),
                pool.submit(simultaneous, admin, **FORBIDDEN),
            )
            assert permitted.result()["overview"] == own.result()["overview"] == owner_view["overview"]
            without(refused.result(), *protected)
        profile(admin, reader, {"topicId": main["id"]}, **MISSING)
        assert profile(admin, reader) == profile(reader.client, reader)
        no_write = admin.request("POST", "tasks", {
            "assigneeId": owner.id, "title": "R19 切换后禁止代为交办",
        }, **FORBIDDEN)
        without(no_write, *protected)
    finally:
        admin.request("DELETE", "session/impersonation")
    profile(admin, owner, **FORBIDDEN)
    print("R19 HTTP: 并发按有效身份返回、公开档案保留、跨身份科研/日志/周报/指导/任务/决定拒绝", flush=True)


def check_deleted_progress_source(accounts, week):
    advisor, owner = accounts.advisor.client, accounts.third
    student = owner.client
    topic = R08["create_topic"](advisor, owner, "R19 裁剪已删日志版的课题")
    task = assign(advisor, owner, "R19 同一日志两版分别作为进展来源", topicId=topic["id"])
    R08["transition"](student, task, "in_progress")
    text_v1, text_v2 = "R19 进展依据第一版", "R19 进展依据第二版"
    log = R08["add_log"](student, task, document(text_v1))
    log_path = R08["log_path"](task, log)
    assert student.request("PATCH", log_path, {"version": 1, "blocks": document(text_v2)})["version"] == 2
    report_path = R13["report_path"](owner, week)
    draft = student.request("GET", report_path)
    task_facts = {fact["summary"]: fact["id"] for fact in draft["tasks"] if fact["canCite"]}
    update_event = next(event for event in R08["task_details"](student, task)["timeline"] if event["kind"] == "log_updated")
    assert task_facts[text_v1] == log["id"] and task_facts[text_v2] == update_event["id"]
    conclusions = {
        "R19 保留第一版日志结论": {"sourceId": log["id"]},
        "R19 已删除的第二版日志结论": {"sourceId": update_event["id"]},
        "R19 同课题独立结论仍有效": {"topicId": topic["id"]},
    }
    saved = R13["submit_report"](owner, week, progress=[
        {"conclusion": statement, **source} for statement, source in conclusions.items()
    ])
    by_conclusion = {row["conclusion"]: row for row in saved["progress"]}
    assert by_conclusion["R19 保留第一版日志结论"]["sourceKind"] == "task_log"
    assert by_conclusion["R19 已删除的第二版日志结论"]["sourceKind"] == "task_event"
    filters = {"kind": "progress", "topicId": topic["id"]}

    def visible(actor):
        return {row["title"]: row["id"] for row in profile(actor, owner, filters)["entries"]}

    before = {title: row["id"] for title, row in by_conclusion.items()}
    assert visible(student) == visible(advisor) == before
    assert student.request("PATCH", log_path, {
        "version": 2, "blocks": document("R19 保留日志当前正文的第三版"),
    })["version"] == 3
    assert visible(student) == visible(advisor) == before
    advisor.request("DELETE", f"{log_path}/versions/2", status=204)
    assert [row["version"] for row in student.request("GET", log_path + "/versions")] == [1, 3]
    expected = set(conclusions) - {"R19 已删除的第二版日志结论"}
    observed = {"student": set(visible(student)), "advisor": set(visible(advisor))}
    print(f"R19 HTTP: 删除第二版后科研档案进展，学生={sorted(observed['student'])}；导师={sorted(observed['advisor'])}",
          flush=True)
    return observed == {"student": expected, "advisor": expected}


def check_report_feedback_scope(db, accounts, week):
    owner, advisor = accounts.fourth, accounts.advisor.client
    student = owner.client
    previous = date.fromisoformat(week) - timedelta(days=7)
    reports = R13["REPORTS"]
    # Use current schema and current endpoints, with an earlier reporting boundary only in this lease.
    query(db, f"UPDATE labtrack.weekly_report_settings SET enabled_at = '{previous} 00:00:00+08'::timestamptz")
    reports["earlier_membership"](db, owner, previous - timedelta(days=7))
    a, b, c = (R08["create_topic"](advisor, owner, title) for title in (
        "R19 跨周复用结论课题 A", "R19 后版才新增进展课题 B", "R19 后版才交办课题 C",
    ))
    reports["backdate_topic"](db, a, previous - timedelta(days=7))
    origin_report = R13["submit_report"](owner, previous, progress=[{
        "conclusion": "R19 首周得到且次周重复引用的结论", "topicId": a["id"],
    }])
    [original] = origin_report["progress"]
    carried = {"id": original["id"]}
    first = R13["submit_report"](owner, week, progress=[carried])
    assert first["progress"] == [original]
    current_path = R13["report_path"](owner, week)
    first_note = advisor.request("POST", current_path + "/feedback", {
        "version": first["version"], "body": "R19 只针对复用课题 A 的原周报留言",
    }, status=201)

    def visible(actor, topic=None):
        filters = {"topicId": topic["id"]} if topic else None
        return {row["id"] for row in profile(actor, owner, filters)["overview"]["feedback"]}

    initial = {actor: {key: first_note["id"] in visible(client, topic) for key, topic in (
        ("A", a), ("B", b), ("C", c)
    )} for actor, client in (("student", student), ("advisor", advisor))}
    revised = R13["revise"](student, current_path, first["version"], progress=[
        carried, {"conclusion": "R19 仅修订后才出现的课题 B 结论", "topicId": b["id"]},
    ])
    assert revised["version"] > first["version"]
    assert {row["topicId"] for row in revised["progress"]} == {a["id"], b["id"]}
    assigned = advisor.request("POST", current_path + "/tasks", {
        "version": revised["version"], "title": "R19 后版周报向课题 C 交办", "topicId": c["id"],
    }, status=201)["task"]
    assert assigned["topicId"] == c["id"]
    second_note = advisor.request("POST", current_path + "/feedback", {
        "version": revised["version"], "body": "R19 可追溯后版周报与交办的留言",
    }, status=201)
    both = {first_note["id"], second_note["id"]}
    assert visible(student) == visible(advisor) == both
    lookup = {first_note["id"]: "原版留言", second_note["id"]: "后版留言"}
    observed = {
        actor: {key: sorted(lookup[note] for note in visible(client, topic)) for key, topic in (("A", a), ("B", b), ("C", c))}
        for actor, client in (("student", student), ("advisor", advisor))
    }
    print(f"R19 HTTP: 跨周引用及修订后按课题裁剪留言，修订前={initial}；修订后={observed}", flush=True)
    expected_initial = {"A": True, "B": False, "C": False}
    expected = {"A": sorted(lookup.values()), "B": ["后版留言"], "C": ["后版留言"]}
    return initial == {"student": expected_initial, "advisor": expected_initial} and observed == {
        "student": expected, "advisor": expected,
    }


def prepare_collaborator_assignment(accounts):
    advisor = accounts.advisor.client
    owner, collaborator, nonmember = accounts.student, accounts.browser_reader, accounts.third
    main_title = "R19 协作者本人主课题"
    R02["assign"](accounts.admin, collaborator, accounts.advisor)
    R02["set_title"](advisor, collaborator, main_title)
    main = R02["main_topic"](collaborator, main_title)
    owned = R08["create_topic"](advisor, collaborator, "R19 协作者另一个负责的课题")
    shared = R08["create_topic"](advisor, owner, "R19 可交办的在研协作课题")
    paused = R08["create_topic"](advisor, owner, "R19 已暂停的协作课题")
    for topic in (shared, paused):
        assert collaborator.id in ids(R08["change_members"](advisor, topic, "add", collaborator))
    paused = advisor.request("GET", f"topics/{paused['id']}")
    assert R02["decide"](advisor, paused, "pause")["state"] == "paused"
    successor_topic = R08["create_topic"](advisor, nonmember, "R19 换人后可选的个人课题")

    assert collaborator.client.request("GET", "tasks") == []
    before = profile(advisor, collaborator)["overview"]
    assert before["upcoming"] == []
    assert {(row["id"], row["role"], row["state"]) for row in before["topics"]} == {
        (main["id"], "main", "active"), (owned["id"], "owner", "active"),
        (shared["id"], "collaborator", "active"), (paused["id"], "collaborator", "paused"),
    }
    advisor.request("POST", "tasks", {
        "assigneeId": nonmember.id, "title": "R19 非成员不得接收共享任务", "topicId": shared["id"],
    }, **FORBIDDEN)
    advisor.request("POST", "tasks", {
        "assigneeId": collaborator.id, "title": "R19 暂停的课题不得新交办任务", "topicId": paused["id"],
    }, status=422, code="TASK_TOPIC_INELIGIBLE")
    for topic in (shared, paused):
        assert advisor.request("GET", "tasks?" + urlencode({"topicId": topic["id"]})) == []
    print("R19 HTTP: 无任务学生在研与暂停协作关系有效，非成员 403、暂停课题 422", flush=True)
    return {
        "student": {"id": collaborator.id, "name": collaborator.person["name"]},
        "nonmember": {"id": nonmember.id, "name": nonmember.person["name"]},
        "main": main_title, "owned": owned["title"], "paused": paused["title"],
        "shared": {"id": shared["id"], "title": shared["title"]},
        "successorTopic": successor_topic["title"],
    }


def test_r19(db, origin, accounts):
    advisor, student = accounts.advisor.client, accounts.student
    today = date.fromisoformat(student.client.request("GET", "journals")["today"])
    due = (today + timedelta(days=2)).isoformat()
    independent = assign(advisor, student, OWN_TITLE, dueDate=due)
    initial = profile(student.client, student)
    assert "overview" in initial, "本人科研档案缺少概览，无法定位刚交办的到期任务"
    R02["assign"](accounts.admin, student, accounts.advisor)
    R02["set_title"](advisor, student, MAIN_OLD)
    main = R02["main_topic"](student, MAIN_OLD)
    main_task = assign(advisor, student, "R19 留在原归属的主课题任务", topicId=main["id"])
    R08["transition"](student.client, main_task, "in_progress")
    main_log = R08["add_log"](student.client, main_task, document("R19 主课题日志正文"))
    topic, shared, collaboration = prepare_collaboration(accounts)
    personal = prepare_personal(accounts, today, independent, main, shared)
    report, decision, current = prepare_decision(accounts, today, independent)

    check_filters(accounts, main, main_task, main_log, topic, personal)
    overview = profile(student.client, student)["overview"]
    declined = check_declined_task(accounts, report)
    assert [row["id"] for row in overview["upcoming"]][:1] == [independent["id"]]
    assert ids(overview["upcoming"]) == {independent["id"], main_task["id"], shared["id"]}
    assert ids(overview["weekItems"]) == {personal["plan"]["id"]}
    assert overview["weekItems"][0]["goal"] == OWN_PLAN
    assert any(row["kind"] == "weekly_report" and row["id"] == personal["feedback"]
               and row["weekStart"] == personal["week"] for row in overview["feedback"])
    assert any(row["kind"] == "guidance" and row["id"] == personal["guidance"] for row in overview["feedback"])
    assert overview["lastDecisions"] == [{
        "id": decision["id"], "meetingId": report["meetingId"], "presentationId": report["presentationId"],
        "taskId": independent["id"], "title": OWN_TITLE, "date": report["date"], "decision": "link",
        "originalDueDate": due, "dueDate": current["dueDate"], "status": current["status"], "disposition": "active",
        "confirmation": "confirmed",
    }]
    without(overview, INTERNAL_NOTE, DECISION_NOTE, OWN_REPORT, OWN_JOURNAL, OWN_COMMENT, '"score"')
    check_privacy(origin, accounts, main, independent, report, decision, personal)
    print("R19 HTTP: 正式改题保留旧任务归属；类型、日期、课题筛选；决定原期限与当前执行状态并存", flush=True)
    assert initial["overview"]["upcoming"] == [{
        "id": independent["id"], "title": OWN_TITLE, "topicId": None, "dueDate": due, "status": "not_started",
        "confirmation": "confirmed",
    }]

    progress_scoped = check_deleted_progress_source(accounts, personal["week"])
    feedback_scoped = check_report_feedback_scope(db, accounts, personal["week"])
    assert progress_scoped and feedback_scoped, (
        f"已删除进展依据裁剪={progress_scoped}，按原周报修订与课题裁剪留言={feedback_scoped}"
    )

    future = []
    for index, name in enumerate(("桌面", "窄屏"), start=2):
        day = str(today + timedelta(days=index))
        meeting = advisor.request("POST", "meetings", {
            "heldDate": day, "title": f"R19 {name}科研复核组会", "attendeeIds": [accounts.advisor.id],
        }, status=201)
        future.append({"id": meeting["id"], "title": meeting["title"], "date": day})
    collaborator_assignment = prepare_collaborator_assignment(accounts)
    board = advisor.request("GET", "research/board?" + urlencode({"name": "学生"}))
    board_index = next(index for index, row in enumerate(board["rows"]) if row["studentId"] == student.id)
    return {
        "student": {"id": student.id, "name": student.person["name"]},
        "other": {"id": accounts.other.id, "name": accounts.other.person["name"]},
        "main": {"id": main["id"], "title": MAIN_NEW},
        "privateTaskTitle": OWN_TITLE, "privateTaskId": independent["id"],
        "plan": OWN_PLAN, "progress": OWN_PROGRESS, "feedback": OWN_FEEDBACK, "guidance": OWN_GUIDANCE,
        "journalBody": OWN_JOURNAL, "journalComment": OWN_COMMENT, "reportBody": OWN_REPORT,
        "privateNote": INTERNAL_NOTE, "journalDay": personal["journalDay"], "week": personal["week"],
        "report": report, "oldDue": due, "newDue": current["dueDate"], "meetings": future, "declined": declined,
        "discussionTask": collaboration,
        "boardIndex": board_index,
        "collaboratorAssignment": collaborator_assignment,
    }
