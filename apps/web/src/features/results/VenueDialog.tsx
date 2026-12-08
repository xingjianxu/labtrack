import { useId, useState, type FormEvent } from "react";
import { Alert, Button, Dialog, Form, Input, Select, Text, useToast } from "@bixlab/mtone";
import { api, errorCode, errorMessage, originHeader, type ApiErrorBody } from "../../lib/api";
import { journalLevelOptions, type Edition, type JournalLevel, type Venue, type VenueDetail, type VenueKind } from "./venues";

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

const journalTextFields = [
  ["abbreviation", "简称"],
  ["issn", "ISSN"],
  ["cn", "CN 刊号"],
  ["publisher", "出版社"],
] as const;

type JournalTextFields = Pick<VenueDetail, (typeof journalTextFields)[number][0]>;
type JournalFields = JournalTextFields & Pick<VenueDetail, "journalLevels">;

async function save(change: VenueChange, fields: { name: string; year: number; journalFields: JournalFields }): Promise<ChangeResult> {
  const header = originHeader();
  const { name, year } = fields;
  switch (change.type) {
    case "createVenue":
      return api.POST("/api/venues", { params: { header }, body: { kind: change.kind, name } });
    case "editVenue":
      return api.PATCH("/api/venues/{venueId}", {
        params: { header, path: { venueId: change.venue.id } },
        body: { name, version: change.venue.version, ...fields.journalFields },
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
        body: { name, year, version: change.edition.version },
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
  const journal = change.type === "editVenue" && change.venue.kind === "journal" ? change.venue : undefined;
  const [name, setName] = useState(record?.name ?? "");
  const [year, setYear] = useState("edition" in change ? String(change.edition.year) : "");
  const [journalTextEdits, setJournalTextEdits] = useState<JournalTextFields>({});
  const [journalLevels, setJournalLevels] = useState<JournalLevel[]>(journal?.journalLevels ?? []);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const formId = useId();
  const toast = useToast();
  const deleting = change.type === "deleteVenue" || change.type === "deleteEdition";
  const hasYear = change.type === "createEdition" || change.type === "editEdition";

  async function submit(event: FormEvent) {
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
    const journalFields = journal ? { ...journalTextEdits, journalLevels } : {};
    setError("");
    setSaving(true);
    try {
      const result = await save(change, { name: name.trim(), year: yearValue, journalFields });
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
            {journal && (
              <>
                {journalTextFields.map(([field, label]) => (
                  <Form.Item key={field} label={label}>
                    <Input
                      aria-label={label}
                      defaultValue={journal[field] ?? ""}
                      maxLength={200}
                      onChange={(event) => {
                        const value = event.target.value;
                        setJournalTextEdits((previous) => ({ ...previous, [field]: value }));
                      }}
                    />
                  </Form.Item>
                ))}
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
              </>
            )}
            {hasYear && (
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
            )}
          </>
        )}
      </Form>
    </Dialog>
  );
}
