import { useId, useState, type FormEvent } from "react";
import { Alert, Button, Dialog, Form, Input, Select, Text, useToast } from "@bixlab/mtone";
import { api, errorCode, errorMessage, originHeader, type ApiErrorBody } from "../../lib/api";
import { venueKindOptions, type Edition, type Venue, type VenueKind } from "./venues";

export type VenueChange =
  | { type: "createVenue" }
  | { type: "editVenue" | "deleteVenue"; venue: Venue }
  | { type: "createEdition"; venueId: string }
  | { type: "editEdition" | "deleteEdition"; edition: Edition };

const titles: Record<VenueChange["type"], string> = {
  createVenue: "新建载体",
  editVenue: "编辑载体",
  deleteVenue: "删除载体",
  createEdition: "新建届次",
  editEdition: "编辑届次",
  deleteEdition: "删除届次",
};

type ChangeResult = { response: Response; error?: ApiErrorBody; data?: Venue | Edition };

async function save(change: VenueChange, fields: { kind: VenueKind; name: string; year: number }): Promise<ChangeResult> {
  const header = originHeader();
  const { kind, name, year } = fields;
  switch (change.type) {
    case "createVenue":
      return api.POST("/api/venues", { params: { header }, body: { kind, name } });
    case "editVenue":
      return api.PATCH("/api/venues/{venueId}", {
        params: { header, path: { venueId: change.venue.id } },
        body: { name, version: change.venue.version },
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
  const [name, setName] = useState(record?.name ?? "");
  const [kind, setKind] = useState<VenueKind>("journal");
  const [year, setYear] = useState("edition" in change ? String(change.edition.year) : "");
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
    setError("");
    setSaving(true);
    try {
      const result = await save(change, { name: name.trim(), kind, year: yearValue });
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
      title={titles[change.type]}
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
            {change.type === "createVenue" && (
              <Form.Item label="类别" required>
                <Select
                  label="类别"
                  value={kind}
                  onValueChange={(value) => setKind(value === "conference" ? "conference" : "journal")}
                  options={venueKindOptions}
                />
              </Form.Item>
            )}
            <Form.Item label="名称" required>
              <Input aria-label="名称" value={name} onChange={(event) => setName(event.target.value)} required />
            </Form.Item>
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
