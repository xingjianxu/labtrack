import { Alert, Form, Select, Spinner } from "@bixlab/mtone";
import { useVenueDetail, useVenueList, venueKindLabels, type Edition } from "./venues";

export type PublicationVenueChoice =
  | { kind: "journal"; journalId: string }
  | { kind: "conference"; conferenceId: string; conferenceEditionId: string | null };

export function ConferenceEditionSelect({ editions, value, onChange, disabled }: {
  editions: Edition[];
  value: string | null;
  onChange: (editionId: string | null) => void;
  disabled?: boolean;
}) {
  return (
    <Form.Item label="会议届次">
      <Select
        label="会议届次"
        placeholder={editions.length ? "选择会议届次" : "暂无会议届次"}
        value={value}
        onValueChange={onChange}
        disabled={disabled || editions.length === 0}
        options={editions.map((edition) => ({ value: edition.id, label: `${edition.year} 年 · ${edition.name}` }))}
        searchable
        clearable
      />
    </Form.Item>
  );
}

export function PublicationVenueSelect({ value, onChange, disabled }: {
  value: PublicationVenueChoice | null;
  onChange: (choice: PublicationVenueChoice | null) => void;
  disabled?: boolean;
}) {
  const venues = useVenueList();
  const conference = value?.kind === "conference" ? value : null;
  const { data: detail, error: detailError } = useVenueDetail(conference?.conferenceId ?? null);
  const selectedVenue = value?.kind === "journal" ? value.journalId : conference?.conferenceId;

  return (
    <>
      {venues.error && <Alert tone="error" title={venues.error} />}
      <Form.Item label="发表载体">
        <Select
          label="发表载体"
          placeholder="选择期刊或会议系列"
          options={(venues.data ?? []).map((venue) => ({
            value: venue.id,
            label: `${venue.name}（${venueKindLabels[venue.kind]}）`,
          }))}
          value={selectedVenue ?? null}
          disabled={disabled || !venues.data}
          onValueChange={(id) => {
            const venue = venues.data?.find((row) => row.id === id);
            if (!venue) onChange(null);
            else if (venue.kind === "journal") onChange({ kind: "journal", journalId: venue.id });
            else onChange({ kind: "conference", conferenceId: venue.id, conferenceEditionId: null });
          }}
          searchable
          clearable
        />
      </Form.Item>
      {conference && (detailError ? <Alert tone="error" title={detailError} /> : !detail ? (
        <Spinner label="加载会议届次" />
      ) : (
        <ConferenceEditionSelect
          editions={detail.editions}
          value={conference.conferenceEditionId}
          onChange={(conferenceEditionId) => onChange({ ...conference, conferenceEditionId })}
          disabled={disabled}
        />
      ))}
    </>
  );
}
