import { useId, useState, type FormEvent } from "react";
import { Alert, Button, DatePicker, Dialog, Form, Input, Select, Text, useToast } from "@bixlab/mtone";
import { api, errorCode, errorMessage, originHeader, type ApiErrorBody } from "../../lib/api";
import {
  conferenceLevelOptions,
  journalLevelOptions,
  type ConferenceLevel,
  type Edition,
  type JournalLevel,
  type Venue,
  type VenueDetail,
  type VenueKind,
} from "./venues";

export type VenueChange =
  | { type: "createVenue"; kind: VenueKind }
  | { type: "editVenue" | "deleteVenue"; venue: VenueDetail }
  | { type: "createEdition"; venueId: string }
  | { type: "editEdition" | "deleteEdition"; edition: Edition };

function dialogTitle(change: VenueChange): string {
  switch (change.type) {
    case "createVenue":
      return change.kind === "journal" ? "新建期刊" : "新建会议";
    case "editVenue":
      return change.venue.kind === "journal" ? "编辑期刊" : "编辑会议";
    case "deleteVenue":
      return change.venue.kind === "journal" ? "删除期刊" : "删除会议";
    case "createEdition":
      return "新建届次";
    case "editEdition":
      return "编辑届次";
    case "deleteEdition":
      return "删除届次";
  }
}

type ChangeResult = { response: Response; error?: ApiErrorBody; data?: Venue | Edition };

const abbreviationField = ["abbreviation", "简称"] as const;
const journalTextFields = [
  abbreviationField,
  ["issn", "ISSN"],
  ["cn", "CN 刊号"],
  ["publisher", "出版社"],
] as const;

const editionTextFields = [
  ["country", "国家或地区"],
  ["hostCity", "举办城市"],
  ["publisher", "出版社"],
  ["isbn", "ISBN"],
  ["issn", "ISSN"],
] as const;

const editionDateFields = [
  ["startedAt", "开始日期"],
  ["endedAt", "结束日期"],
] as const;

type VenueTextFields = Pick<VenueDetail, (typeof journalTextFields)[number][0]>;
type VenueFields = VenueTextFields & Pick<VenueDetail, "journalLevels" | "conferenceLevel">;
type EditionDateField = (typeof editionDateFields)[number][0];
type EditionFields = Pick<Edition, EditionDateField | (typeof editionTextFields)[number][0] | "sessionNumber">;

function editionDate(value: string | null | undefined) {
  return value?.slice(0, 10) ?? "";
}

async function save(change: VenueChange, fields: {
  name: string;
  year: number;
  venueFields: VenueFields;
  editionFields: EditionFields;
}): Promise<ChangeResult> {
  const header = originHeader();
  const { name, year } = fields;
  switch (change.type) {
    case "createVenue":
      return api.POST("/api/venues", { params: { header }, body: { kind: change.kind, name } });
    case "editVenue":
      return api.PATCH("/api/venues/{venueId}", {
        params: { header, path: { venueId: change.venue.id } },
        body: { name, version: change.venue.version, ...fields.venueFields },
      });
    case "deleteVenue":
      return api.DELETE("/api/venues/{venueId}", {
        params: { header, path: { venueId: change.venue.id }, query: { version: change.venue.version } },
      });
    case "createEdition":
      return api.POST("/api/venues/{venueId}/editions", {
        params: { header, path: { venueId: change.venueId } },
        body: { name, year },
      });
    case "editEdition":
      return api.PATCH("/api/venues/{venueId}/editions/{editionId}", {
        params: { header, path: { venueId: change.edition.conferenceId, editionId: change.edition.id } },
        body: { name, year, version: change.edition.version, ...fields.editionFields },
      });
    case "deleteEdition":
      return api.DELETE("/api/venues/{venueId}/editions/{editionId}", {
        params: {
          header,
          path: { venueId: change.edition.conferenceId, editionId: change.edition.id },
          query: { version: change.edition.version },
        },
      });
  }
}

export function VenueDialog({ change, close, saved, refresh }: {
  change: VenueChange;
  close: () => void;
  saved: (id?: string) => void;
  refresh?: () => void;
}) {
  const record = "venue" in change ? change.venue : "edition" in change ? change.edition : undefined;
  const venue = change.type === "editVenue" ? change.venue : undefined;
  const edition = change.type === "editEdition" ? change.edition : undefined;
  const journal = venue?.kind === "journal";
  const conference = venue?.kind === "conference";
  const [name, setName] = useState(record?.name ?? "");
  const [year, setYear] = useState("edition" in change ? String(change.edition.year) : "");
  const [venueTextEdits, setVenueTextEdits] = useState<VenueTextFields>({});
  const [journalLevels, setJournalLevels] = useState<JournalLevel[]>(venue?.journalLevels ?? []);
  const [conferenceLevel, setConferenceLevel] = useState<ConferenceLevel | null>(venue?.conferenceLevel ?? null);
  const [editionEdits, setEditionEdits] = useState<EditionFields>({});
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const formId = useId();
  const toast = useToast();
  const deleting = change.type === "deleteVenue" || change.type === "deleteEdition";
  const hasYear = change.type === "createEdition" || change.type === "editEdition";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || stale) return;
    if (!deleting && !name.trim()) {
      setError("请填写名称");
      return;
    }
    const yearValue = Number(year);
    if (hasYear && (!Number.isInteger(yearValue) || yearValue < 1 || yearValue > 9999)) {
      setError("请填写 1 至 9999 之间的年份");
      return;
    }
    const venueFields: VenueFields = { ...venueTextEdits };
    if (journal) venueFields.journalLevels = journalLevels;
    if (conference && conferenceLevel !== (venue.conferenceLevel ?? null)) {
      venueFields.conferenceLevel = conferenceLevel;
    }
    if (edition) {
      const invalidDate = event.currentTarget.querySelector<HTMLInputElement>('input[aria-invalid="true"]');
      if (invalidDate) {
        invalidDate.focus();
        setError("请填写有效的起止日期");
        return;
      }
      const start = editionDate(editionEdits.startedAt === undefined ? edition.startedAt : editionEdits.startedAt);
      const end = editionDate(editionEdits.endedAt === undefined ? edition.endedAt : editionEdits.endedAt);
      if ((editionEdits.startedAt !== undefined || editionEdits.endedAt !== undefined) && start && end && start > end) {
        setError("开始日期不能晚于结束日期");
        return;
      }
    }
    setError("");
    setSaving(true);
    try {
      const result = await save(change, { name: name.trim(), year: yearValue, venueFields, editionFields: editionEdits });
      if (!result.response.ok) {
        if (errorCode(result.error) === "STALE_VERSION") {
          setStale(true);
          setError("记录已更新，请关闭后重新操作");
          refresh?.();
          return;
        }
        setError(errorMessage(result.error));
        return;
      }
      toast.success({ title: deleting ? "记录已删除" : "记录已保存" });
      saved(result.data?.id);
    } catch {
      setError("操作失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !saving) close(); }}
      title={dialogTitle(change)}
      footer={
        <div className="lt-row">
          <Button variant="ghost" disabled={saving} onClick={close}>取消</Button>
          <Button
            form={formId}
            type="submit"
            variant="solid"
            tone={deleting ? "danger" : "accent"}
            loading={saving}
            disabled={stale}
          >
            {deleting ? "删除" : "保存"}
          </Button>
        </div>
      }
    >
      <Form id={formId} onSubmit={submit} className="lt-stack">
        {error && <Alert tone="error" title={error} />}
        {deleting ? (
          <Text>确认删除「{"edition" in change ? `${year} 年 · ` : ""}{name}」？</Text>
        ) : (
          <>
            <Form.Item label="名称" required>
              <Input aria-label="名称" value={name} onChange={(event) => setName(event.target.value)} required />
            </Form.Item>
            {venue && (journal ? journalTextFields : [abbreviationField]).map(([field, label]) => (
              <Form.Item key={field} label={label}>
                <Input
                  aria-label={label}
                  defaultValue={venue[field] ?? ""}
                  maxLength={200}
                  onChange={(event) => {
                    const value = event.target.value;
                    setVenueTextEdits((previous) => ({ ...previous, [field]: value }));
                  }}
                />
              </Form.Item>
            ))}
            {journal && (
              <Form.Item label="等级">
                <Select
                  label="等级"
                  mode="multiple"
                  clearable
                  options={journalLevelOptions}
                  value={journalLevels}
                  onValueChange={(levels) => setJournalLevels(
                    journalLevelOptions.filter(({ value }) => levels.includes(value)).map(({ value }) => value),
                  )}
                />
              </Form.Item>
            )}
            {conference && (
              <Form.Item label="等级">
                <Select
                  label="等级"
                  clearable
                  options={conferenceLevelOptions}
                  value={conferenceLevel}
                  onValueChange={(level) => setConferenceLevel(
                    conferenceLevelOptions.find(({ value }) => value === level)?.value ?? null,
                  )}
                />
              </Form.Item>
            )}
            {hasYear && (
              <div className="lt-form-grid">
                <Form.Item label="年份" required>
                  <Input
                    aria-label="年份"
                    type="number"
                    min={1}
                    max={9999}
                    value={year}
                    onChange={(event) => setYear(event.target.value)}
                    required
                  />
                </Form.Item>
                {edition && (
                  <>
                    <Form.Item label="届数">
                      <Input
                        aria-label="届数"
                        type="number"
                        min={1}
                        max={2147483647}
                        defaultValue={edition.sessionNumber ?? ""}
                        onChange={(event) => {
                          const value = event.target.valueAsNumber;
                          setEditionEdits((previous) => ({
                            ...previous, sessionNumber: Number.isNaN(value) ? null : value,
                          }));
                        }}
                      />
                    </Form.Item>
                    {editionTextFields.map(([field, label]) => (
                      <Form.Item key={field} label={label}>
                        <Input
                          aria-label={label}
                          defaultValue={edition[field] ?? ""}
                          maxLength={200}
                          onChange={(event) => {
                            const value = event.target.value;
                            setEditionEdits((previous) => ({ ...previous, [field]: value }));
                          }}
                        />
                      </Form.Item>
                    ))}
                    {editionDateFields.map(([field, label]) => (
                      <Form.Item key={field} label={label}>
                        <DatePicker
                          label={label}
                          clearable
                          value={editionDate(editionEdits[field] === undefined ? edition[field] : editionEdits[field])}
                          onValueChange={(value) => setEditionEdits((previous) => ({
                            ...previous,
                            [field]: value === editionDate(edition[field])
                              ? undefined
                              : value ? `${value}T00:00:00Z` : null,
                          }))}
                        />
                      </Form.Item>
                    ))}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </Form>
    </Dialog>
  );
}
