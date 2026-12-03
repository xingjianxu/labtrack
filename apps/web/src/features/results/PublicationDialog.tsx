import { useEffect, useId, useState, type FormEvent } from "react";
import { Alert, Button, Dialog, Form, Input, Select, Spinner } from "@bixlab/mtone";
import type { components } from "@labtrack/api-client";
import { api, errorCode, errorMessage, KIND_LABELS, originHeader } from "../../lib/api";
import { useSession } from "../auth/session";
import { listContributorCandidates } from "../people/queries";
import { canManageResults } from "./access";
import { PublicationVenueSelect, type PublicationVenueChoice } from "./PublicationVenueSelect";
import { listProjects, type Project } from "./queries";

export type Paper = components["schemas"]["PublicationDetail"];
type AuthorInput = components["schemas"]["PublicationAuthorInput"];
type Candidate = components["schemas"]["ContributorCandidate"];

function selectedVenue(paper?: Paper): PublicationVenueChoice | null {
  if (paper?.venue?.kind === "journal") return { kind: "journal", journalId: paper.venue.id };
  if (paper?.venue?.kind === "edition" && paper.venueDisplay?.conferenceId) {
    return {
      kind: "conference",
      conferenceId: paper.venueDisplay.conferenceId,
      conferenceEditionId: paper.venue.id,
    };
  }
  return null;
}

export function PublicationDialog({
  paper,
  close,
  saved,
  refresh,
}: {
  paper?: Paper;
  close: () => void;
  saved: (paper: Paper) => void;
  refresh?: () => void;
}) {
  const formId = useId();
  const actor = useSession().session!.effective;
  const manager = canManageResults(actor);
  const [title, setTitle] = useState(paper?.title ?? "");
  const [month, setMonth] = useState(paper?.publicationMonth ?? "");
  const [authors, setAuthors] = useState<AuthorInput[]>(
    paper?.authors.map(({ personId, corresponding }) => ({ personId, corresponding })) ?? [
      { personId: actor.personId, corresponding: false },
    ],
  );
  const [venue, setVenue] = useState<PublicationVenueChoice | null>(() => selectedVenue(paper));
  const [projectIds, setProjectIds] = useState(paper?.projects.map((p) => p.id) ?? []);
  const [options, setOptions] = useState<{ people: Candidate[]; projects: Project[] }>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([
      listContributorCandidates(signal),
      listProjects({ signal }),
    ])
      .then(([people, projects]) => {
        if (signal.aborted) return;
        if (people.data && projects.data) setOptions({ people: people.data, projects: projects.data });
        else setError(errorMessage(people.error ?? projects.error));
      })
      .catch(() => {
        if (!signal.aborted) setError("无法读取署名或资助项目");
      });
    return () => controller.abort();
  }, []);
  const names = new Map(
    options?.people.map((p) => [
      p.id,
      [p.name, KIND_LABELS[p.kind], p.affiliation].filter(Boolean).join(" · "),
    ]),
  );
  function move(index: number, offset: number) {
    const reordered = [...authors];
    [reordered[index], reordered[index + offset]] = [reordered[index + offset], reordered[index]];
    setAuthors(reordered);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || stale || !options) return;
    if (!authors.length || !title.trim()) {
      setError("请填写论文名称并选择第一作者");
      return;
    }
    if (venue?.kind === "conference" && !venue.conferenceEditionId) {
      setError("请选择具体会议届次或清除载体");
      return;
    }
    const body: components["schemas"]["PublicationDraftInput"] = {
      title: title.trim(),
      authors,
      projectIds,
      publicationMonth: month || null,
      venue: !venue
        ? null
        : venue.kind === "journal"
          ? { kind: "journal", id: venue.journalId }
          : { kind: "edition", id: venue.conferenceEditionId! },
    };
    setError("");
    setSaving(true);
    const header = originHeader();
    try {
      const result = paper
        ? await api.PUT("/api/publications/{publicationId}", {
            params: { header, path: { publicationId: paper.id } },
            body: { ...body, version: paper.version },
          })
        : await api.POST("/api/publications", { params: { header }, body });
      if (result.data) saved(result.data);
      else {
        setError(errorMessage(result.error));
        if (errorCode(result.error) === "STALE_VERSION") {
          setStale(true);
          refresh?.();
        }
      }
    } catch {
      setError("保存失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      title={paper ? "编辑论文" : "登记论文"}
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
      footer={
        <div className="lt-row">
          <Button variant="ghost" disabled={saving} onClick={close}>
            取消
          </Button>
          <Button
            type="submit"
            tone="accent"
            variant="solid"
            form={formId}
            disabled={!options || stale}
            loading={saving}
          >
            保存
          </Button>
        </div>
      }
    >
      <Form id={formId} className="lt-stack" onSubmit={save}>
        {error && <Alert tone="error" title={error} />}
        <Form.Item label="论文名称" required>
          <Input
            aria-label="论文名称"
            maxLength={200}
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Form.Item>
        {!options && !error && <Spinner label="加载人员与项目" />}
        <Form.Item label="作者署名" required>
          <div className="lt-stack">
            <ol>
              {authors.map(({ personId, corresponding }, index) => (
                <li key={personId}>
                  <div className="lt-row">
                    <span>{names.get(personId) ?? (personId === actor.personId ? actor.name : "")}</span>
                    <label>
                      <input
                        type="checkbox"
                        checked={corresponding}
                        onChange={(e) =>
                          setAuthors(
                            authors.map((a) =>
                              a.personId === personId ? { ...a, corresponding: e.target.checked } : a,
                            ),
                          )
                        }
                      />{" "}
                      通讯作者
                    </label>
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      disabled={index <= (manager ? 0 : 1)}
                      onClick={() => move(index, -1)}
                    >
                      上移
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      disabled={index + 1 === authors.length || (!manager && index === 0)}
                      onClick={() => move(index, 1)}
                    >
                      下移
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      disabled={!manager && index === 0}
                      onClick={() => setAuthors(authors.filter((a) => a.personId !== personId))}
                    >
                      移除
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
            <Select
              label="添加作者"
              placeholder="添加作者"
              searchable
              value={null}
              disabled={!options}
              options={Array.from(names, ([value, label]) => ({ value, label })).filter(
                ({ value }) => !authors.some((a) => a.personId === value),
              )}
              onValueChange={(id) => {
                if (id) setAuthors([...authors, { personId: id, corresponding: false }]);
              }}
            />
          </div>
        </Form.Item>
        <PublicationVenueSelect value={venue} onChange={setVenue} />
        <Form.Item label="发表年月">
          <Input
            aria-label="发表年月"
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </Form.Item>
        <Form.Item label="资助项目">
          <div className="lt-stack">
            {options?.projects
              .filter((project) => projectIds.includes(project.id))
              .map((p) => (
                <div className="lt-row" key={p.id}>
                  <span>{p.title}</span>
                  <Button
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={() => setProjectIds(projectIds.filter((id) => id !== p.id))}
                  >
                    移除
                  </Button>
                </div>
              ))}
            <Select
              label="添加资助项目"
              placeholder="添加资助项目"
              value={null}
              searchable
              disabled={!options}
              options={(options?.projects ?? [])
                .filter((p) => !projectIds.includes(p.id))
                .map((p) => ({ value: p.id, label: p.title }))}
              onValueChange={(id) => {
                if (id) setProjectIds([...projectIds, id]);
              }}
            />
          </div>
        </Form.Item>
      </Form>
    </Dialog>
  );
}
