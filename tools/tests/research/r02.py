"""Exercise thesis-backed research topics and decisions over the public API."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
from threading import Barrier
from uuid import UUID

from host_db import query


journals = runpy.run_path(str(Path(__file__).resolve().parents[2] / "test-journals"))
fixtures = journals["fixtures"]
Member = journals["Member"]
EXPECTED_MIGRATION = 30
INITIAL_TITLE = "显微图像的旧生效题目"
BROWSER_TITLE = "光谱测量的原生效题目"


def assign(administrator, member, advisor):
    path = f"people/{member.id}"
    version = administrator.request("GET", path)["version"]
    administrator.request("PATCH", path, {"advisorId": advisor.id, "version": version})


def seed(binary, origin):
    accounts = journals["seed"](binary, origin)
    assign(accounts.admin, accounts.student, accounts.advisor)
    person = accounts.admin.request("POST", "people", {
        "name": "课题浏览器学生", "kind": "student", "advisorId": accounts.advisor.id,
    }, status=201)
    client, account_id = fixtures["setup_account"](
        accounts.admin, origin, person["id"], person["version"],
        "topic-browser@example.test", complete_student=True,
    )
    accounts.browser_student = Member(client, person, account_id)
    return accounts


def thesis_path(student):
    return f"people/{student.id}/thesis"


def thesis(student):
    return student.client.request("GET", thesis_path(student))


def set_title(actor, student, title):
    return actor.request("PUT", thesis_path(student) + "-title", {
        "title": title, "version": thesis(student)["version"],
    })


def request_title(student, title):
    path = thesis_path(student) + "-requests"
    request = student.client.request("POST", path, {"title": title}, status=201)["history"][0]
    assert request["outcome"] == "pending" and request["proposedTitle"] == title
    return f"{path}/{request['id']}"


def main_topic(student, title):
    topics = student.client.request("GET", "topics")
    [main] = [topic for topic in topics if topic["mainFor"] is not None]
    assert main["mainFor"] == main["ownerId"] == student.id
    record = thesis(student)
    assert main["title"] == record["currentTitle"] == title
    assert main["id"] == record["mainTopicId"]
    return main


def topic_path(topic):
    return f"topics/{topic['id']}"


def decide(actor, topic, action, note=None, **expectation):
    return actor.request("POST", topic_path(topic) + "/decision", {
        "version": topic["version"], "action": action, "note": note,
    }, **expectation)


def prepare_previous(_db, _origin, accounts):
    student, browser = accounts.student, accounts.browser_student
    original = set_title(accounts.advisor.client, student, INITIAL_TITLE)
    assert original["currentTitle"] == INITIAL_TITLE
    request_title(browser, "旧版尚未生效的题目")
    unapproved = thesis(browser)
    assert unapproved["currentTitle"] is None

    def verify():
        for member, prior in ((student, original), (browser, unapproved)):
            current = thesis(member)
            for field in ("currentTitle", "version", "history", "finalFile"):
                assert current[field] == prior[field], f"旧版学位论文升级后变更了 {field}"
        migrated = main_topic(student, INITIAL_TITLE)
        assert migrated["state"] == "active"
        [period] = student.client.request("GET", topic_path(migrated))["periods"]
        assert period["state"] == "active" and period["actorId"] is None and period["endedAt"] is None
        assert thesis(browser)["mainTopicId"] is None
        assert browser.client.request("GET", "topics") == []
        pending = unapproved["history"][0]["id"]
        browser.client.request("POST", f"{thesis_path(browser)}-requests/{pending}/withdraw")
        print("旧版生效题目只生成一个主课题，待审题目未生成课题，题目版本和历史保持一致", flush=True)

    return verify


def exercise_rename(accounts, before):
    student = accounts.student
    advisor = accounts.advisor.client
    advisor.request("PATCH", topic_path(before), {"version": before["version"], "title": "越过题目审批"}, status=422)
    assert main_topic(student, INITIAL_TITLE)["id"] == before["id"]
    rejected_title = "未采纳的显微图像题目"
    rejected = request_title(student, rejected_title)
    assert main_topic(student, INITIAL_TITLE)["id"] == before["id"]
    advisor.request("POST", rejected + "/decision", {"outcome": "rejected", "note": "保留原测量范围"})
    assert main_topic(student, INITIAL_TITLE)["id"] == before["id"]

    withdrawn = request_title(student, "学生撤回的显微图像题目")
    student.client.request("POST", withdrawn + "/withdraw")
    assert main_topic(student, INITIAL_TITLE)["id"] == before["id"]

    approved_title = "显微图像的批准题目"
    approved = request_title(student, approved_title)
    accounts.peer.client.request("POST", approved + "/decision", {"outcome": "approved"}, status=403)
    advisor.request("POST", approved + "/decision", {"outcome": "approved"})
    after = main_topic(student, approved_title)
    assert after["id"] == before["id"] and after["title"] == approved_title
    assert student.client.request("GET", topic_path(before))["title"] == approved_title
    current = set_title(accounts.admin, student, "管理员直接维护的生效题目")
    assert current["currentTitle"] == "管理员直接维护的生效题目"
    assert "mainTopicId" not in current
    assert main_topic(student, current["currentTitle"])["id"] == before["id"]
    admin_title = "管理员批准的生效题目"
    admin_request = request_title(student, admin_title)
    accounts.admin.request("POST", admin_request + "/decision", {"outcome": "approved"})
    updated = main_topic(student, admin_title)
    assert updated["id"] == before["id"]
    return updated


def exercise_proposals(accounts):
    other, advisor = accounts.other, accounts.advisor.client
    assert thesis(other)["currentTitle"] is None and thesis(other)["mainTopicId"] is None
    assert other.client.request("GET", "topics") == []
    details = {
        "title": "未定论文题目的样品提议", "goal": "私有提议目标：比较两批样品",
        "expected": "样品比较表", "dueDate": "2027-03-15",
    }
    other.client.request("POST", "topics", {**details, "ownerId": None}, status=422, code="INVALID_FIELDS")
    assert other.client.request("GET", "topics") == []
    other.client.request("POST", "topics", {**details, "ownerId": accounts.student.id}, status=403)
    proposal = other.client.request("POST", "topics", details, status=201)
    assert proposal["state"] == "proposed" and proposal["mainFor"] is None
    assert proposal["ownerId"] == other.id
    assert all(proposal[field] == value for field, value in details.items())
    assert proposal["permissions"] == {"edit": True, "decisions": []}
    decide(other.client, proposal, "approve", status=403, code="FORBIDDEN")
    accounts.admin.request("GET", "topics", status=403)
    accounts.admin.request("POST", "topics", {**details, "ownerId": other.id}, status=403)
    decide(accounts.admin, proposal, "approve", status=403, code="FORBIDDEN")
    outsider = accounts.student.client
    assert all(topic["ownerId"] == accounts.student.id for topic in outsider.request("GET", "topics"))
    outsider.request("GET", f"topics?ownerId={other.id}", status=403, code="FORBIDDEN")
    denied = outsider.request("GET", topic_path(proposal), status=404)
    assert all(value not in str(denied) for value in details.values())

    revision = decide(advisor, proposal, "request_revision", "补充样品来源")
    assert revision["state"] == "revision"
    amended = other.client.request("PATCH", topic_path(proposal), {
        "version": revision["version"], "goal": "复核已登记的三份样品", "dueDate": None,
    })
    assert amended["state"] == "revision" and amended["dueDate"] is None
    assert amended["title"] == details["title"] and amended["expected"] == details["expected"]
    assert amended["goal"] == "复核已登记的三份样品"
    resubmitted = decide(other.client, amended, "resubmit", "已补充来源")
    assert resubmitted["state"] == "proposed"

    simultaneous = Barrier(2)

    def race(member):
        simultaneous.wait(timeout=10)
        return decide(member.client, resubmitted, "approve", "同意开展采样", status=(200, 409))

    with ThreadPoolExecutor(2) as workers:
        answers = list(workers.map(race, (accounts.advisor, accounts.peer)))
    [approved] = [answer for answer in answers if answer.get("state") == "active"]
    assert sum(answer.get("code") == "STALE_VERSION" for answer in answers) == 1
    assert approved["version"] == resubmitted["version"] + 1
    assert approved["mainFor"] is None and thesis(other)["currentTitle"] is None
    assert approved["permissions"]["edit"] is True
    edit = {"version": resubmitted["version"], "goal": "已过时的课题修改"}
    other.client.request("PATCH", topic_path(approved), edit, status=409, code="STALE_VERSION")
    other.client.request("PATCH", topic_path(approved), {**edit, "version": approved["version"]},
                         status=403, code="FORBIDDEN")
    outsider.request("PATCH", topic_path(approved), edit, status=404, code="NOT_FOUND")
    assert other.client.request("GET", topic_path(approved))["goal"] == amended["goal"]
    paused = decide(advisor, approved, "pause", "等待设备")
    resumed = decide(advisor, paused, "resume", "设备已到")
    completed = decide(advisor, resumed, "complete", "已收齐比较表")
    assert completed["state"] == "completed"
    periods = completed["periods"]
    assert [period["state"] for period in periods] == [
        "proposed", "revision", "proposed", "active", "paused", "active", "completed",
    ]
    assert [period["note"] for period in periods] == [
        None, "补充样品来源", "已补充来源", "同意开展采样", "等待设备", "设备已到", "已收齐比较表",
    ]
    assert periods[0]["actorId"] == periods[2]["actorId"] == other.id
    assert periods[3]["actorId"] in {accounts.advisor.id, accounts.peer.id}
    assert periods[-1]["endedAt"] is None
    for prior, following in zip(periods, periods[1:]):
        assert prior["startedAt"] <= prior["endedAt"] == following["startedAt"]
    return completed


def exercise_topic_adoption(db, accounts, old_main, other_topic):
    student, advisor = accounts.student, accounts.advisor.client
    created = advisor.request("POST", "topics", {
        "ownerId": student.id, "title": "已开展的分辨率对比课题", "goal": "保留承接前的研究目标",
    }, status=201)
    assert created["state"] == "active" and created["mainFor"] is None
    choice = decide(advisor, created, "pause", "等待下一批材料")
    archived = advisor.request("POST", "topics", {
        "ownerId": student.id, "title": "技术方向终止案例",
    }, status=201)
    assert decide(advisor, archived, "terminate", "设备不再可用")["state"] == "terminated"
    pending = student.client.request("POST", "topics", {"title": "不能直接承接的学生提议"}, status=201)
    request = request_title(student, "新方向的学位论文题目")
    decision_path = request + "/decision"
    approve = {"outcome": "approved"}
    accounts.admin.request("POST", decision_path, {**approve, "mainTopicId": pending["id"]}, status=403)
    for ineligible in (pending, archived, other_topic):
        advisor.request("POST", decision_path, {**approve, "mainTopicId": ineligible["id"]},
                        status=422, code="TOPIC_MAIN_INELIGIBLE")
    advisor.request("POST", decision_path, {"outcome": "rejected", "mainTopicId": choice["id"]}, status=422)
    assert main_topic(student, old_main["title"])["id"] == old_main["id"]
    assert thesis(student)["history"][0]["outcome"] == "pending"
    assert student.client.request("GET", topic_path(pending))["state"] == "proposed"

    renamed = advisor.request("POST", decision_path, {**approve, "mainTopicId": choice["id"]})
    main = main_topic(student, renamed["currentTitle"])
    assert main["id"] == choice["id"] and main["goal"] == choice["goal"]
    assert main["state"] == "paused"
    previous = student.client.request("GET", topic_path(old_main))
    for field in ("id", "ownerId", "title", "state"):
        assert previous[field] == old_main[field], f"原课题承接后丢失了 {field}"
    assert previous["mainFor"] is None
    assert student.client.request("GET", topic_path(choice))["title"] == "新方向的学位论文题目"
    student_id, old_id, new_id = (UUID(value) for value in (student.id, old_main["id"], choice["id"]))
    assert query(db, f"""SELECT count(*) FROM labtrack.research_topic_main previous_main
        JOIN labtrack.research_topic_main current_main USING (student_id)
        WHERE previous_main.student_id = '{student_id}'
            AND previous_main.topic_id = '{old_id}' AND current_main.topic_id = '{new_id}'
            AND previous_main.ended_at = current_main.started_at AND current_main.ended_at IS NULL""") == "1"

    direct = {"title": "重新启用原课题的生效题目", "version": renamed["version"], "mainTopicId": old_main["id"]}
    accounts.admin.request("PUT", thesis_path(student) + "-title", direct, status=403, code="FORBIDDEN")
    advisor.request("PUT", thesis_path(student) + "-title", direct)
    assert main_topic(student, direct["title"])["id"] == old_main["id"]
    assert student.client.request("GET", topic_path(choice))["title"] == "新方向的学位论文题目"


def test_r02(db, _origin, accounts):
    student, advisor = accounts.student, accounts.advisor.client
    if thesis(student)["currentTitle"] is None:
        assert set_title(advisor, student, INITIAL_TITLE)["currentTitle"] == INITIAL_TITLE
    before = main_topic(student, INITIAL_TITLE)
    assert before["state"] == "active"
    after = exercise_rename(accounts, before)
    other_topic = exercise_proposals(accounts)
    exercise_topic_adoption(db, accounts, after, other_topic)

    browser = accounts.browser_student
    assert set_title(advisor, browser, BROWSER_TITLE)["currentTitle"] == BROWSER_TITLE
    browser_topic = main_topic(browser, BROWSER_TITLE)
    assert "history" not in accounts.peer.client.request("GET", thesis_path(browser))
    accounts.other.client.request("GET", thesis_path(browser), status=403)
    accounts.admin.request("POST", "session/impersonation", {"targetAccountId": accounts.other.account_id})
    try:
        accounts.admin.request("GET", topic_path(browser_topic), status=404)
    finally:
        accounts.admin.request("DELETE", "session/impersonation")
    print("HTTP 已核对主课题复用与承接、决策并发及历史、学生和纯管理员权限", flush=True)
    return {
        "studentId": browser.id,
        "studentName": browser.person["name"],
        "thesisTopicId": browser_topic["id"],
        "initialTitle": BROWSER_TITLE,
        "otherId": accounts.other.id,
    }
