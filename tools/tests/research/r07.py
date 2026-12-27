"""Verify journal task links over HTTP and prepare the isolated browser scenarios."""

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import json
from threading import Barrier
from urllib.parse import urlencode
from uuid import UUID, uuid4

from host_db import query


EXPECTED_MIGRATION = 34
BODY = "r07spectralbaseline 独立实验日志正文"
LATER_BODY = "r07spectralrepeat 复测后修改的实验日志正文"
COMMENT = "R07 私密导师留言：请在下轮校准前复查"
BROWSER_BODY = "R07 浏览器自动和手动保存的记录"
BROWSER_COMMENT = "R07 仅获授权的人可以看见这条留言"


def paragraph(text):
    return [{"type": "paragraph", "content": [{"type": "text", "text": text}]}]


def create_task(advisor, member, title):
    return advisor.request("POST", "tasks", {"assigneeId": member.id, "title": title}, status=201)["task"]


def journal_path(member, day):
    return f"journals/{member.id}/{day}"


def save(actor, path, revision, blocks, **expected):
    return actor.request("PUT", path, {"revision": revision, "blocks": blocks}, **expected)


def set_links(actor, path, revision, task_ids, **expected):
    return actor.request("PUT", path + "/tasks", {"revision": revision, "taskIds": task_ids}, **expected)


def get_links(actor, path):
    result = actor.request("GET", path + "/tasks")
    assert set(result) == {"taskIds"}, result
    return result["taskIds"]


def reverse_links(actor, task_id, **expected):
    return actor.request("GET", f"tasks/{task_id}/journal-links", **expected)


def request_window(student, path):
    pending = student.request("POST", path + "/requests", {"reason": "补录实验和对应任务"})
    assert pending["state"] == "pending"
    return pending["requests"][-1]["id"], pending["revision"]


def approve_window(advisor, path, request_id):
    detail = advisor.request("POST", path + "/decision", {"requestId": request_id, "approve": True})
    assert detail["state"] == "editing" and detail["editableUntil"]
    return detail["revision"]


def finish_window(student, path, revision):
    detail = student.request("POST", path + "/finish", {"revision": revision})
    assert detail["state"] == "locked"
    return detail


def expire_window(db, request_id):
    request_id = UUID(request_id)
    # Move only this leased request and preserve the 24-hour approval window.
    expired = query(db, f"""
        UPDATE labtrack.journal_request
        SET requested_at=statement_timestamp()-interval '26 hours',
            decided_at=statement_timestamp()-interval '25 hours',
            expires_at=statement_timestamp()-interval '1 hour'
        WHERE id='{request_id}' AND status='approved' AND ended_at IS NULL RETURNING id
    """)
    assert expired == str(request_id)


def prepare_previous(_db, _origin, accounts):
    student = accounts.student
    advisor = accounts.advisor.client
    today = date.fromisoformat(student.client.request("GET", "journals")["today"])
    path = journal_path(student, today - timedelta(days=8))
    created = create_task(advisor, student, "R07 升级前已存在的任务")
    task_path = f"tasks/{created['id']}"
    task = student.client.request("GET", task_path)["task"]
    request_id, _ = request_window(student.client, path)
    revision = approve_window(advisor, path, request_id)
    written = save(student.client, path, revision, paragraph("R07 升级前的已锁定正文"))
    locked = finish_window(student.client, path, written["revision"])
    advisor.request("POST", path + "/comments", {"text": "R07 升级前的导师留言"})
    previous = student.client.request("GET", path)
    assert len(locked["versions"]) == 1 and previous["commentCount"] == 1

    def verify():
        current = student.client.request("GET", path)
        [version] = current["versions"]
        assert version.pop("taskIds") == []
        assert current == previous, "upgrade changed the legacy journal, version, request or comment"
        assert student.client.request("GET", task_path)["task"] == task, "upgrade changed the student's task view"
        assert get_links(student.client, path) == []
        assert reverse_links(student.client, task["id"]) == []

    return verify


def alternate_client(origin, existing):
    separate = type(existing)(origin)
    for cookie in existing.cookies:
        separate.cookies.set_cookie(cookie)
    return separate


def race_body_and_links(origin, student, path, revision, task_a, task_b):
    simultaneous = Barrier(2, timeout=5)
    other_session = alternate_client(origin, student)
    blocks = paragraph(BODY)

    def write_body():
        simultaneous.wait()
        result = save(student, path, revision, blocks, status=(200, 409))
        return student.status, result

    def write_links():
        simultaneous.wait()
        result = set_links(other_session, path, revision, [task_a], status=(200, 409))
        return other_session.status, result

    with ThreadPoolExecutor(max_workers=2) as pool:
        body_attempt = pool.submit(write_body)
        links_attempt = pool.submit(write_links)
    body_status, body_result = body_attempt.result()
    links_status, links_result = links_attempt.result()
    assert {body_status, links_status} == {200, 409}, (body_status, links_status)
    if body_status == 200:
        assert links_result["code"] == "STALE_VERSION"
        assert set(get_links(student, path)) == {task_a, task_b}
        assert body_result["blocks"] == blocks
        final = set_links(student, path, body_result["revision"], [task_a])
    else:
        assert body_result["code"] == "STALE_VERSION"
        assert get_links(student, path) == [task_a]
        assert not student.request("GET", path)["filled"]
        final = save(student, path, links_result["revision"], blocks)
    assert final["revision"] == revision + 2
    assert student.request("GET", path)["blocks"] == blocks
    assert get_links(student, path) == [task_a]
    return final["revision"]


def check_today(origin, accounts, today, task_a, task_b, foreign):
    student = accounts.student
    peer = accounts.other.client
    advisor = accounts.advisor.client
    path = journal_path(student, today)
    assert get_links(student.client, path) == []
    assert set_links(student.client, path, 0, []) == {"revision": 0}
    day_filter = urlencode({"from": today, "to": today})
    assert student.client.request("GET", "journals?" + day_filter)["total"] == 0
    assert reverse_links(student.client, task_a) == []
    anonymous = type(student.client)(origin)
    anonymous.request("GET", path + "/tasks", status=401, code="UNAUTHENTICATED")
    reverse_links(anonymous, task_a, status=401, code="UNAUTHENTICATED")

    update = set_links(student.client, path, 0, [task_a, task_b, task_a])
    assert update == {"revision": 1}
    links = student.client.request("GET", path + "/tasks")
    assert set(links["taskIds"]) == {task_a, task_b} and len(links["taskIds"]) == 2
    assert set(get_links(advisor, path)) == {task_a, task_b}
    detail = student.client.request("GET", path)
    assert not detail["filled"] and detail["versions"] == [] and detail["revision"] == update["revision"]
    assert {item["id"] for item in detail["tasks"]} == {task_a, task_b}
    assert all(item["executable"] for item in detail["tasks"])
    assert all(not item["executable"] for item in advisor.request("GET", path)["tasks"])
    options = student.client.request("GET", path + "/task-candidates?limit=1&offset=1")
    assert options["total"] == 2 and len(options["items"]) == 1
    advisor.request("GET", path + "/task-candidates", status=403, code="FORBIDDEN")
    assert set_links(student.client, path, update["revision"], [task_b, task_a]) == update

    peer.request("GET", path + "/tasks", status=404, code="NOT_FOUND")
    set_links(peer, path, update["revision"], [], status=404, code="NOT_FOUND")
    set_links(advisor, path, update["revision"], [], status=403, code="FORBIDDEN")
    reverse_links(peer, task_a, status=404, code="NOT_FOUND")
    for invalid in (foreign, str(uuid4())):
        set_links(student.client, path, update["revision"], [task_a, invalid], status=422, code="INVALID_FIELDS")
    set_links(student.client, path, 0, [task_a], status=409, code="STALE_VERSION")
    assert student.client.request("GET", path) == detail
    assert set(get_links(student.client, path)) == {task_a, task_b}

    revision = race_body_and_links(origin, student.client, path, update["revision"], task_a, task_b)
    [entry] = reverse_links(student.client, task_a)
    assert entry == {"studentId": student.id, "date": str(today)}
    assert reverse_links(advisor, task_a) == [entry]
    assert reverse_links(student.client, task_b) == []
    advisor.request("POST", path + "/comments", {"text": COMMENT})
    assert student.client.request("GET", path)["revision"] == revision
    return revision


def check_locks_and_versions(db, accounts, today, task_a, task_b, revision):
    student, advisor = accounts.student, accounts.advisor.client
    yesterday = today - timedelta(days=1)
    # Move the already saved row across the Shanghai lock boundary inside the lease.
    moved = query(db, f"""
        UPDATE labtrack.journal SET journal_date='{yesterday}', updated_at=updated_at-interval '1 day'
        WHERE student_id='{student.id}' AND journal_date='{today}' RETURNING journal_date
    """)
    assert moved == str(yesterday)
    path = journal_path(student, yesterday)
    set_links(student.client, path, revision, [task_b], status=409, code="JOURNAL_STATE_CONFLICT")
    locked = student.client.request("GET", path)
    assert locked["state"] == "locked" and locked["editableUntil"] is None
    [first] = locked["versions"]
    assert first["number"] == 1 and first["taskIds"] == [task_a] and first["blocks"] == paragraph(BODY)
    matches = advisor.request("GET", "journals?" + urlencode({"q": "r07spectralbaseline"}))
    assert matches["total"] == 1 and matches["items"][0]["date"] == str(yesterday)
    assert accounts.other.client.request("GET", "journals?" + urlencode({"q": "r07spectralbaseline"}))["total"] == 0

    request_id, pending_revision = request_window(student.client, path)
    set_links(student.client, path, pending_revision, [task_b], status=409, code="JOURNAL_STATE_CONFLICT")
    editable_revision = approve_window(advisor, path, request_id)
    updated = set_links(student.client, path, editable_revision, [task_a, task_b])
    assert updated == {"revision": editable_revision + 1}
    finished = finish_window(student.client, path, updated["revision"])
    assert finished["versions"] == [first], "an association-only change must preserve the only body version"
    assert finished["blocks"] == paragraph(BODY)
    assert set(get_links(student.client, path)) == {task_a, task_b}

    request_id, _ = request_window(student.client, path)
    editable_revision = approve_window(advisor, path, request_id)
    updated = set_links(student.client, path, editable_revision, [task_b])
    written = save(student.client, path, updated["revision"], paragraph(LATER_BODY))
    expire_window(db, request_id)
    set_links(student.client, path, written["revision"], [], status=409, code="JOURNAL_STATE_CONFLICT")
    expired = student.client.request("GET", path)
    assert expired["state"] == "locked" and expired["editableUntil"] is None
    [ended] = [request for request in expired["requests"] if request["id"] == request_id]
    assert ended["endKind"] == "expired"
    original, second = expired["versions"]
    assert original == first
    assert second["number"] == 2 and second["requestId"] == request_id
    assert second["blocks"] == paragraph(LATER_BODY) and second["taskIds"] == [task_b]
    assert get_links(student.client, path) == [task_b]
    assert student.client.request("GET", path) == expired, "expiry settlement must not create another version"
    return yesterday


def check_reassignment(accounts, day, task_b):
    student, successor = accounts.student, accounts.other
    advisor = accounts.advisor.client
    task_id = task_b["id"]
    path = journal_path(student, day)
    visible = [{"studentId": student.id, "date": str(day)}]
    assert reverse_links(student.client, task_id) == reverse_links(advisor, task_id) == visible
    denied = reverse_links(successor.client, task_id, status=404, code="NOT_FOUND")
    assert reverse_links(accounts.admin, task_id) == []

    reassigned = advisor.request("POST", f"tasks/{task_id}/reassign", {
        "version": task_b["version"], "assigneeId": successor.id,
    })
    assert reassigned["task"]["assignee"]["id"] == successor.id
    assert successor.client.request("GET", f"tasks/{task_id}")["task"]["id"] == task_id
    assert reverse_links(successor.client, task_id) == []
    assert reverse_links(advisor, task_id) == visible
    assert reverse_links(student.client, task_id, status=404, code="NOT_FOUND") == denied
    denied_detail = successor.client.request("GET", path, status=404, code="NOT_FOUND")
    denied_links = successor.client.request("GET", path + "/tasks", status=404, code="NOT_FOUND")
    for result in (denied_detail, denied_links):
        serialized = json.dumps(result, ensure_ascii=False)
        assert all(private not in serialized for private in (str(day), BODY, LATER_BODY, COMMENT, task_b["title"]))
    assert get_links(student.client, path) == []
    student_detail = student.client.request("GET", path)
    assert student_detail["tasks"] == []
    assert student_detail["versions"][-1]["taskIds"] == []
    assert get_links(advisor, path) == [task_id]
    assert advisor.request("GET", path)["versions"][-1]["taskIds"] == [task_id]

    today = day + timedelta(days=1)
    own_path = journal_path(successor, today)
    linked = set_links(successor.client, own_path, 0, [task_id])
    own = {"studentId": successor.id, "date": str(today)}
    assert reverse_links(successor.client, task_id) == [own]
    assert reverse_links(advisor, task_id) == [own, *visible]
    assert reverse_links(accounts.admin, task_id) == []
    assert set_links(successor.client, own_path, linked["revision"], []) == {"revision": linked["revision"] + 1}
    assert get_links(successor.client, own_path) == []
    assert not successor.client.request("GET", own_path)["filled"]
    assert reverse_links(advisor, task_id) == visible


def prepare_browser(db, accounts, today):
    student, advisor = accounts.student, accounts.advisor.client
    task_a = create_task(advisor, student, "R07 浏览器甲：光谱校准")
    for index in range(10):
        create_task(advisor, student, f"R07 浏览器分页候选 {index + 1:02d}")
    task_b = create_task(advisor, student, "R07 浏览器乙：数据复核")
    foreign = create_task(advisor, accounts.other, "R07 浏览器其他学生任务")
    editor_day = today - timedelta(days=3)
    path = journal_path(student, editor_day)
    request_id, _ = request_window(student.client, path)
    revision = approve_window(advisor, path, request_id)
    updated = set_links(student.client, path, revision, [task_a["id"]])
    saved = save(student.client, path, updated["revision"], paragraph(BROWSER_BODY))
    advisor.request("POST", path + "/comments", {"text": BROWSER_COMMENT})
    expire_window(db, request_id)
    return {
        "studentId": student.id,
        "studentName": student.person["name"],
        "today": str(today),
        "expiredDay": str(editor_day),
        "expiredRevision": saved["revision"],
        "taskA": {"id": task_a["id"], "title": task_a["title"]},
        "taskB": {"id": task_b["id"], "title": task_b["title"]},
        "foreignTitle": foreign["title"],
        "body": BROWSER_BODY,
        "comment": BROWSER_COMMENT,
    }


def test_r07(db, origin, accounts):
    student, advisor = accounts.student, accounts.advisor.client
    today = date.fromisoformat(student.client.request("GET", "journals")["today"])
    task_a = student.client.request("POST", "tasks", {"title": "R07 学生自建实验任务"}, status=201)["task"]
    task_b = create_task(advisor, student, "R07 导师交办实验任务")
    foreign = create_task(advisor, accounts.other, "R07 非本人执行任务")
    revision = check_today(origin, accounts, today, task_a["id"], task_b["id"], foreign["id"])
    yesterday = check_locks_and_versions(db, accounts, today, task_a["id"], task_b["id"], revision)
    check_reassignment(accounts, yesterday, task_b)
    print("R07 HTTP: own tasks, deduplication, shared revision race, stable snapshots, approval expiry, and private reverse lookup after reassignment", flush=True)
    return prepare_browser(db, accounts, today)
