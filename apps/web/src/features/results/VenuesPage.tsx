import { useState } from "react";
import { Alert, Button, Empty, Form, Input, PageLayout, Select, Spinner, Table, Text, Title } from "@bixlab/mtone";
import { useSession } from "../../auth";
import { navigate } from "../../router";
import { ConferenceEditionSelect } from "./PublicationVenueSelect";
import { canManageResults } from "./access";
import { VenueDialog, type VenueChange } from "./VenueDialog";
import { useVenueDetail, useVenueList, venueKindLabels, venueKindOptions, type VenueKind } from "./venues";

export function VenuesPage() {
  const { session } = useSession();
  const manager = canManageResults(session?.effective);
  const [kind, setKind] = useState<VenueKind | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const venues = useVenueList(kind ?? undefined, query || undefined);

  return (
    <PageLayout
      title="发表载体"
      bordered={false}
      actions={manager && (
        <Button tone="accent" variant="solid" onClick={() => setCreating(true)}>新建载体</Button>
      )}
    >
      <div className="lt-stack">
        <Form
          className="lt-row"
          onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); }}
        >
          <Select
            label="类别"
            value={kind}
            options={venueKindOptions}
            placeholder="全部类别"
            clearable
            onValueChange={(value) => setKind(value === "journal" || value === "conference" ? value : null)}
          />
          <Input aria-label="载体名称" placeholder="载体名称" value={search} onChange={(event) => setSearch(event.target.value)} />
          <Button type="submit" variant="outline">搜索</Button>
        </Form>
        {venues.error ? <Alert tone="error" title={venues.error} /> : !venues.data ? (
          <Spinner label="加载发表载体" />
        ) : venues.data.length === 0 ? <Empty title="没有匹配的发表载体" /> : (
          <div className="lt-table-wrap">
            <Table highlightOnHover>
              <thead><tr><th>名称</th><th>类别</th></tr></thead>
              <tbody>
                {venues.data.map((venue) => (
                  <tr key={venue.id}>
                    <td><Button variant="ghost" onClick={() => navigate(`/venues/${venue.id}`)}>{venue.name}</Button></td>
                    <td>{venueKindLabels[venue.kind]}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </div>
      {creating && (
        <VenueDialog
          change={{ type: "createVenue" }}
          close={() => setCreating(false)}
          saved={(id) => { setCreating(false); if (id) navigate(`/venues/${id}`); }}
        />
      )}
    </PageLayout>
  );
}

export function VenueDetailPage({ venueId }: { venueId: string }) {
  const { session } = useSession();
  const manager = canManageResults(session?.effective);
  const [change, setChange] = useState<VenueChange | null>(null);
  const [editionId, setEditionId] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const { data: venue, error } = useVenueDetail(venueId, revision);
  const refresh = () => setRevision((value) => value + 1);

  return (
    <PageLayout
      title={venue?.name ?? "发表载体"}
      bordered={false}
      actions={
        <>
          <Button variant="ghost" onClick={() => navigate("/venues")}>返回载体目录</Button>
          {manager && venue && (
            <>
              <Button variant="outline" onClick={() => setChange({ type: "editVenue", venue })}>编辑载体</Button>
              <Button variant="outline" tone="danger" onClick={() => setChange({ type: "deleteVenue", venue })}>删除载体</Button>
            </>
          )}
        </>
      }
    >
      <div className="lt-stack">
        {error ? <Alert tone="error" title={error} /> : !venue ? (
          <Spinner label="加载发表载体" />
        ) : (
          <>
            <Text muted>{venueKindLabels[venue.kind]}</Text>
            {venue.kind === "conference" && (manager ? (
              <section className="lt-stack" aria-labelledby="conference-editions">
                <div className="lt-row lt-row--between">
                  <Title level={3} id="conference-editions">会议届次</Title>
                  <Button tone="accent" variant="solid" onClick={() => setChange({ type: "createEdition", venueId })}>新建届次</Button>
                </div>
                {venue.editions.length === 0 ? <Empty title="暂无会议届次" /> : (
                  <div className="lt-table-wrap">
                    <Table highlightOnHover>
                      <thead><tr><th>年份</th><th>名称</th><th>操作</th></tr></thead>
                      <tbody>
                        {venue.editions.map((edition) => (
                          <tr key={edition.id}>
                            <td>{edition.year}</td>
                            <td>{edition.name}</td>
                            <td>
                              <div className="lt-row">
                                <Button size="sm" variant="ghost" onClick={() => setChange({ type: "editEdition", edition })}>编辑届次</Button>
                                <Button size="sm" variant="ghost" tone="danger" onClick={() => setChange({ type: "deleteEdition", edition })}>删除届次</Button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                )}
              </section>
            ) : (
              <ConferenceEditionSelect
                editions={venue.editions}
                value={editionId}
                onChange={setEditionId}
              />
            ))}
          </>
        )}
      </div>
      {change && (
        <VenueDialog
          change={change}
          close={() => setChange(null)}
          saved={() => {
            setChange(null);
            if (change.type === "deleteVenue") navigate("/venues");
            else refresh();
          }}
          refresh={refresh}
        />
      )}
    </PageLayout>
  );
}
