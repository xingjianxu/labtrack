"""Shared fixtures for research task, journal, weekly plan, and notification scenarios."""

from datetime import date, timedelta
import json
from pathlib import Path
import runpy
from urllib.parse import urlencode


TOOLS = Path(__file__).resolve().parents[2]
document = runpy.run_path(str(TOOLS / "test-task-materials"))["document"]
JOURNAL_COMMENT = "仅当事人可见的导师日志留言"
WEEKLY_GOAL = "不随任务共享的个人周计划目标"


def today_for(student):
    return date.fromisoformat(student.client.request("GET", "journals")["today"])


def create_task(advisor, student, title, **fields):
    return advisor.request("POST", "tasks", {"assigneeId": student.id, "title": title, **fields},
                           status=201)["task"]


def write_journal(accounts, day, task, body):
    student, advisor = accounts.student, accounts.advisor.client
    path = f"journals/{student.id}/{day}"
    before = student.client.request("GET", path)
    legacy = day < today_for(student)
    if legacy:
        request = student.client.request("POST", path + "/requests", {"reason": "补录实验观察"})
        before = advisor.request("POST", path + "/decision", {
            "requestId": request["requests"][-1]["id"], "approve": True,
        })
    blocks = document(body)
    saved = student.client.request("PUT", path, {"revision": before["revision"], "blocks": blocks})
    linked = student.client.request("PUT", path + "/tasks", {
        "revision": saved["revision"], "taskIds": [task["id"]],
    })
    if legacy:
        student.client.request("POST", path + "/finish", {"revision": linked["revision"]})
    advisor.request("POST", path + "/comments", {"text": JOURNAL_COMMENT})
    return path


def create_weekly_item(student, day, task):
    week = (day - timedelta(days=day.weekday())).isoformat()
    item = student.client.request("POST", "weekly-items", {
        "weekStart": week, "goal": WEEKLY_GOAL, "taskId": task["id"],
    }, status=201)
    params = urlencode({"weekStart": week, "studentId": student.id})
    return f"weekly-items?{params}", item


def expect_clipped(response, *private):
    serialized = json.dumps(response, ensure_ascii=False)
    for marker in private:
        assert marker not in serialized, f"unexpected disclosure of {marker!r}"


def new_notices(actor, before):
    current = actor.request("GET", "notifications")["items"]
    return [notice for notice in current if notice["id"] not in before]


def notice_ids(actor):
    return {notice["id"] for notice in actor.request("GET", "notifications")["items"]}
