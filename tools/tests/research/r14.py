"""Exercise both directions of topic/result links with independent source permissions."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import runpy
from threading import Barrier
from urllib.parse import urlencode
from uuid import UUID, uuid4


TOOLS = Path(__file__).resolve().parents[2]
board = runpy.run_path(str(Path(__file__).with_name("r01.py")))
projects = runpy.run_path(str(TOOLS / "test-projects"))
request_file = projects["request_file"]
EXPECTED_MIGRATION = 41
NOT_FOUND = {"status": 404, "code": "NOT_FOUND"}
FORBIDDEN = {"status": 403, "code": "FORBIDDEN"}
INVALID = {"status": 422, "code": "INVALID_FIELDS"}

file_policies = json.loads(os.environ.get("LABTRACK_FILE_POLICIES", "{}"))
for purpose in ("publication.full_text", "project.contract"):
    file_policies[purpose] = {"maxBytes": 1024 * 1024, "mediaTypes": ["application/pdf"]}
os.environ["LABTRACK_FILE_POLICIES"] = json.dumps(file_policies)


def seed(binary, origin):
    accounts = board["seed"](binary, origin)
    client, account_id, person = projects["member"](accounts.admin, origin, "r14-outsider", "student")
    accounts.outsider = board["Member"](client, person, account_id)
    return accounts


def create_topic(advisor, owner, title):
    return advisor.request("POST", "topics", {"ownerId": owner.id, "title": title}, status=201)


def change_member(advisor, topic, student, action):
    path = f"topics/{topic['id']}/members"
    change = {"action": action, "studentId": student.id}
    preview = advisor.request("POST", path + "/preview", change)
    advisor.request("POST", path, {**change, "scopeVersion": preview["scopeVersion"], "handoffs": []})


def create_paper(owner, title, *, venue=None, coauthor=None):
    authors = [{"personId": owner.id, "corresponding": False}]
    if coauthor is not None:
        authors.append({"personId": coauthor.id, "corresponding": True})
    draft = owner.client.request("POST", "publications", {
        "title": title, "authors": authors, "publicationMonth": "2026-11" if venue else None,
        "venue": {"kind": "journal", "id": venue["id"]} if venue else None, "projectIds": [],
    }, status=201)
    if venue is None:
        return draft
    path = f"publications/{draft['id']}/status"
    accepted = owner.client.request("POST", path, {"version": draft["version"], "action": "accept"})
    assert accepted["status"] == "accepted"
    published = owner.client.request("POST", path, {"version": accepted["version"], "action": "publish"})
    assert published["status"] == "published"
    return published


def results_path(topic):
    return f"topics/{topic['id']}/results"


def source_path(kind, record):
    return f"{kind}s/{record['id']}"


def reverse(actor, kind, record, **expected):
    query = urlencode({"kind": kind, "recordId": record["id"]})
    return actor.request("GET", f"research/result-topics?{query}", **expected)


def link(actor, topic, kind, record, *, status=201, code=None):
    return actor.request("POST", results_path(topic), {"kind": kind, "recordId": record["id"]},
                         status=status, code=code)


def unlink(actor, topic, association, **expected):
    return actor.request("DELETE", f"{results_path(topic)}/{association['id']}", **(expected or {"status": 204}))


def topic_ref(topic):
    return {"id": topic["id"], "title": topic["title"]}


def new_venue(advisor, name):
    return advisor.request("POST", "venues", {"kind": "journal", "name": name}, status=201)


def new_project(advisor, leader, title, *, members=(), funding_number):
    return advisor.request("POST", "projects", {
        "title": title, "leaderId": leader.id, "memberIds": [member.id for member in members],
        "fundingNumber": funding_number,
    }, status=201)


def upload_file(actor, kind, record, purpose, filename):
    path = f"/api/file-owners/{kind}/{record['id']}/{purpose}/files?{urlencode({'filename': filename})}"
    payload = projects["files"]["pdf"](filename)
    raw, _ = request_file(actor, "POST", path, 201, payload)
    file = json.loads(raw)
    assert file["filename"] == filename
    projects["download"](actor, file, payload)
    return file


def file_path(file):
    return f"/api/files/{file['id']}"


def assert_hidden(payload, *values):
    encoded = json.dumps(payload, ensure_ascii=False)
    assert all(value not in encoded for value in values), payload


def assert_entries(actual, *expected):
    assert sorted(actual, key=lambda row: row["id"]) == sorted(expected, key=lambda row: row["id"]), actual


def verify_concurrent_link(accounts, topic, paper):
    simultaneous = Barrier(2)

    def attach(client):
        simultaneous.wait(timeout=10)
        result = link(client, topic, "publication", paper, status=(200, 201))
        return client.status, result

    with ThreadPoolExecutor(2) as workers:
        answers = list(workers.map(attach, [accounts.advisor.client, accounts.peer.client]))
    assert sorted(status for status, _ in answers) == [200, 201]
    assert answers[0][1] == answers[1][1]
    association = answers[0][1]
    assert association == {
        "id": str(UUID(association["id"])), "kind": "publication", "recordId": paper["id"], "title": paper["title"],
    }
    assert link(accounts.advisor.client, topic, "publication", paper, status=200) == association
    return association


def verify_project_access_change(advisor, collaborator, topic, project, project_file, project_link, paper_link):
    student = collaborator.client
    path = source_path("project", project)
    edit = {
        "title": project["title"], "leaderId": project["leader"]["id"], "fundingNumber": project["fundingNumber"],
    }
    joined = advisor.request("PUT", path, {**edit, "version": project["version"], "memberIds": [collaborator.id]})
    assert [member["id"] for member in joined["members"]] == [collaborator.id]
    topic_results = student.request("GET", results_path(topic))
    assert_entries(topic_results, project_link, paper_link)
    assert reverse(student, "project", project) == [topic_ref(topic)]
    detail = student.request("GET", path)
    assert detail["id"] == project["id"] and detail["title"] == project["title"]
    assert_hidden(detail, project_file["id"], project_file["filename"])
    request_file(student, "GET", file_path(project_file), 404, error="NOT_FOUND")

    removed = advisor.request("PUT", path, {**edit, "version": joined["version"], "memberIds": []})
    assert removed["members"] == []
    assert student.request("GET", f"topics/{topic['id']}")["id"] == topic["id"]
    assert student.request("GET", results_path(topic)) == [paper_link]
    assert student.request("GET", "projects") == []
    denial = student.request("GET", path, **NOT_FOUND)
    assert reverse(student, "project", project, **NOT_FOUND) == denial
    assert_hidden(denial, topic["title"], project["id"], project["title"], project_file["filename"])
    raw, _ = request_file(student, "GET", file_path(project_file), 404, error="NOT_FOUND")
    assert_hidden(json.loads(raw), project["title"], project_file["filename"])
    assert reverse(advisor, "project", project) == [topic_ref(topic)]
    assert project_link in advisor.request("GET", results_path(topic))
    projects["download"](advisor, project_file, projects["files"]["pdf"](project_file["filename"]))


def test_r14(_db, origin, accounts):
    advisor, owner, collaborator = accounts.advisor.client, accounts.student, accounts.other
    student, outsider = collaborator.client, accounts.outsider.client
    topic = create_topic(advisor, owner, "R14 课题成果授权交集")
    change_member(advisor, topic, collaborator, "add")
    private_topic = create_topic(advisor, owner, "R14 仅原负责人可读的课题")
    venue = new_venue(advisor, "R14 研究期刊")
    paper = create_paper(owner, "R14 已发表的合作论文", venue=venue, coauthor=accounts.advisor)
    draft = create_paper(owner, "R14 私有论文草稿")
    project = new_project(advisor, owner, "R14 仅原负责人参与的项目", funding_number="R14-PRIVATE")
    draft_file = upload_file(owner.client, "publication", draft, "full_text", "R14-private-draft.pdf")
    project_file = upload_file(advisor, "project", project, "contract", "R14-private-contract.pdf")
    paper_file = upload_file(owner.client, "publication", paper, "full_text", "R14-published-paper.pdf")
    maintainer_paper_before = advisor.request("GET", source_path("publication", paper))
    student_paper_before = student.request("GET", source_path("publication", paper))
    project_before = advisor.request("GET", source_path("project", project))

    assert student.request("GET", results_path(topic)) == []
    assert reverse(student, "publication", paper) == []
    paper_link = verify_concurrent_link(accounts, topic, paper)
    draft_link = link(advisor, topic, "publication", draft)
    project_link = link(advisor, topic, "project", project)
    private_paper_link = link(advisor, private_topic, "publication", paper)
    assert_entries(advisor.request("GET", results_path(topic)), project_link, paper_link, draft_link)
    assert_entries(owner.client.request("GET", results_path(topic)), project_link, paper_link, draft_link)
    assert reverse(owner.client, "publication", draft) == [topic_ref(topic)]
    assert reverse(owner.client, "project", project) == [topic_ref(topic)]
    assert_entries(reverse(advisor, "publication", paper), topic_ref(topic), topic_ref(private_topic))
    assert reverse(student, "publication", paper) == [topic_ref(topic)]
    assert reverse(outsider, "publication", paper) == []
    assert outsider.request("GET", source_path("publication", paper))["id"] == paper["id"]
    assert student.request("GET", results_path(topic)) == [paper_link]
    assert collaborator.id not in [author["personId"] for author in student_paper_before["authors"]]
    assert student.request("GET", "publications?view=drafts") == []
    assert student.request("GET", "projects") == []
    assert advisor.request("GET", source_path("project", project)) == project_before
    projects["download"](student, paper_file, projects["files"]["pdf"](paper_file["filename"]))
    for kind, record, file in (("publication", draft, draft_file), ("project", project, project_file)):
        source_denied = student.request("GET", source_path(kind, record), **NOT_FOUND)
        denied = reverse(student, kind, record, **NOT_FOUND)
        assert denied == source_denied == reverse(student, kind, {"id": str(uuid4())}, **NOT_FOUND)
        assert_hidden(denied, record["id"], record["title"], file["filename"], topic["title"])
        raw, _ = request_file(student, "GET", file_path(file), 404, error="NOT_FOUND")
        assert_hidden(json.loads(raw), record["id"], record["title"], file["filename"])
    for actor, denied_topic in ((student, private_topic), (outsider, topic)):
        denial = actor.request("GET", results_path(denied_topic), **NOT_FOUND)
        assert_hidden(denial, denied_topic["title"], paper["title"], draft["title"], project["title"])
    for actor in (student, owner.client, accounts.admin):
        link(actor, topic, "publication", paper, **FORBIDDEN)
        unlink(actor, topic, paper_link, **FORBIDDEN)
    accounts.admin.request("GET", results_path(topic), **FORBIDDEN)
    anonymous = board["Client"](origin)
    anonymous.request("GET", results_path(topic), status=401, code="UNAUTHENTICATED")
    reverse(anonymous, "publication", paper, status=401, code="UNAUTHENTICATED")
    unlink(advisor, topic, private_paper_link, **NOT_FOUND)
    link(advisor, topic, "publication", {"id": project["id"]}, **NOT_FOUND)
    link(advisor, topic, "thesis", paper, **INVALID)
    reverse(advisor, "thesis", paper, **INVALID)
    reverse(advisor, "project", {"id": "invalid-uuid"}, **INVALID)

    switched = accounts.peer.client
    switched.request("POST", "session/impersonation", {"targetAccountId": collaborator.account_id})
    try:
        identity = switched.request("GET", "session")
        assert identity["real"]["personId"] == accounts.peer.id
        assert identity["effective"]["personId"] == collaborator.id
        assert switched.request("GET", results_path(topic)) == [paper_link]
        assert reverse(switched, "publication", paper) == [topic_ref(topic)]
        reverse(switched, "publication", draft, **NOT_FOUND)
        reverse(switched, "project", project, **NOT_FOUND)
        link(switched, topic, "publication", draft, **FORBIDDEN)
        unlink(switched, topic, paper_link, **FORBIDDEN)
        request_file(switched, "GET", file_path(project_file), 404, error="NOT_FOUND")
    finally:
        switched.request("DELETE", "session/impersonation")
    assert_entries(switched.request("GET", results_path(topic)), project_link, paper_link, draft_link)
    assert reverse(switched, "publication", draft) == [topic_ref(topic)]
    projects["download"](switched, project_file, projects["files"]["pdf"](project_file["filename"]))

    verify_project_access_change(advisor, collaborator, topic, project, project_file, project_link, paper_link)
    change_member(advisor, topic, collaborator, "remove")
    student.request("GET", results_path(topic), **NOT_FOUND)
    assert reverse(student, "publication", paper) == []
    assert student.request("GET", source_path("publication", paper)) == student_paper_before
    unlink(advisor, topic, paper_link)
    unlink(advisor, topic, paper_link, **NOT_FOUND)
    assert reverse(advisor, "publication", paper) == [topic_ref(private_topic)]
    assert advisor.request("GET", source_path("publication", paper)) == maintainer_paper_before
    assert student.request("GET", source_path("publication", paper)) == student_paper_before

    owner.client.request("DELETE", source_path("publication", draft) + f"?version={draft['version']}", status=204)
    assert advisor.request("GET", results_path(topic)) == [project_link]
    owner.client.request("GET", source_path("publication", draft), **NOT_FOUND)
    unlink(advisor, topic, draft_link, **NOT_FOUND)
    reverse(advisor, "publication", draft, **NOT_FOUND)
    request_file(owner.client, "GET", file_path(draft_file), 404, error="NOT_FOUND")
    print("R14 HTTP: verified authorization intersection, minimal projections, deduplication, effective role, "
          "topic and project membership revocation, authorship and linked draft deletion", flush=True)
    return {
        "mutations": prepare_browser(accounts, venue, "R14 浏览器关联"),
        "switching": prepare_browser(accounts, venue, "R14 浏览器切换"),
        "sameTitle": prepare_same_title_browser(accounts, venue),
    }


def prepare_browser(accounts, venue, prefix):
    advisor, owner, collaborator = accounts.advisor.client, accounts.student, accounts.other
    topic = create_topic(advisor, owner, f"{prefix}协作课题")
    change_member(advisor, topic, collaborator, "add")
    private_topic = create_topic(advisor, owner, f"{prefix}私有课题")
    paper = create_paper(owner, f"{prefix}已发表论文", venue=venue, coauthor=accounts.advisor)
    draft = create_paper(owner, f"{prefix}私有草稿")
    private_project = new_project(advisor, owner, f"{prefix}受限项目", funding_number=f"{prefix}-PRIVATE")
    visible_project = new_project(advisor, owner, f"{prefix}可读项目", members=[collaborator],
                                  funding_number=f"{prefix}-VISIBLE")
    draft_file = upload_file(owner.client, "publication", draft, "full_text", "R14-browser-draft.pdf")
    private_file = upload_file(advisor, "project", private_project, "contract", "R14-browser-private-contract.pdf")
    visible_file = upload_file(advisor, "project", visible_project, "contract", "R14-browser-visible-contract.pdf")
    for kind, record in (("publication", draft), ("project", private_project), ("project", visible_project)):
        link(advisor, topic, kind, record)
    link(advisor, private_topic, "publication", paper)
    return {
        "topic": topic_ref(topic), "privateTopic": topic_ref(private_topic), "paper": topic_ref(paper),
        "draft": topic_ref(draft), "privateProject": topic_ref(private_project), "visibleProject": topic_ref(visible_project),
        "files": [{"path": file_path(file), "filename": file["filename"]} for file in (draft_file, private_file, visible_file)],
        "collaboratorId": collaborator.id, "authorNames": [author["name"] for author in paper["authors"]],
    }


def prepare_same_title_browser(accounts, venue):
    advisor, owner = accounts.advisor.client, accounts.student
    topic = create_topic(advisor, owner, "R14 区分同名成果的课题")
    title = "R14 同名论文与项目"
    paper = create_paper(owner, title, venue=venue)
    project = new_project(advisor, owner, title, funding_number="R14-SAME-TITLE")
    link(advisor, topic, "publication", paper)
    project_link = link(advisor, topic, "project", project)
    return {"topic": topic_ref(topic), "paper": topic_ref(paper), "project": topic_ref(project),
            "projectLinkId": project_link["id"]}
