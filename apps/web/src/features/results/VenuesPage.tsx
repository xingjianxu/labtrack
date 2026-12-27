import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  DataTable,
  Empty,
  PageLayout,
  Select,
  Spinner,
  Table,
  Tabs,
  Text,
  Title,
  Toolbar,
  type DataTableColumn,
} from "@bixlab/mtone";
import { PageLink as Link } from "../../lib/page-link";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { ConferenceEditionSelect } from "./PublicationVenueSelect";
import { canManageResults } from "./access";
import { VenueDialog, type VenueChange } from "./VenueDialog";
import {
  conferenceLevelLabels,
  conferenceLevelOptions,
  journalLevelLabels,
  journalLevelOptions,
  useVenueDetail,
  useVenueList,
  venueKindLabels,
  type VenueKind,
  type VenueListItem,
} from "./venues";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";

const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_LENGTH_LIMIT = 200;

const nameColumn: DataTableColumn<VenueListItem> = {
  key: "name",
  render: (_, venue) => <Link href={`/venues/${venue.id}`}>{venue.name}</Link>,
};

const acceptedColumn: DataTableColumn<VenueListItem> = {
  key: "acceptedPublicationCount",
  title: "已录用",
  align: "right",
  sorter: (a, b) => (a.acceptedPublicationCount ?? 0) - (b.acceptedPublicationCount ?? 0),
  sortDirections: ["descend", "ascend"],
  render: (_, venue) => venue.acceptedPublicationCount ?? 0,
};

const venueColumns: Record<VenueKind, DataTableColumn<VenueListItem>[]> = {
  journal: [
    { ...nameColumn, title: "期刊名称" },
    {
      key: "journalLevels",
      title: "等级",
      render: (_, journal) => journal.journalLevels?.map((level) => journalLevelLabels[level]).join(" · ") || "—",
    },
    acceptedColumn,
  ],
  conference: [
    { ...nameColumn, title: "会议名称" },
    {
      key: "conferenceLevel",
      title: "等级",
      render: (_, conference) => conference.conferenceLevel ? conferenceLevelLabels[conference.conferenceLevel] : "—",
    },
    acceptedColumn,
  ],
};

function VenueTabTable({
  kind,
  manager,
  onCreate,
}: {
  kind: VenueKind;
  manager: boolean;
  onCreate: () => void;
}) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState<string>();
  const [journalLevels, setJournalLevels] = useState<string[]>([]);
  const [conferenceLevel, setConferenceLevel] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const venues = useVenueList(kind, query);
  const kindLabel = venueKindLabels[kind];
  const searchLabel = kind === "journal" ? "搜索期刊名称或简称" : "搜索会议名称";

  useEffect(() => {
    const nextQuery = search.trim() || undefined;
    if (nextQuery === query) return;
    const commitSearch = () => {
      setPage(1);
      setQuery(nextQuery);
    };
    if (!nextQuery) {
      commitSearch();
      return;
    }
    const timer = window.setTimeout(commitSearch, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search, query]);

  const rows = venues.data?.filter((venue) => {
    if (kind === "journal") {
      return journalLevels.length === 0 || venue.journalLevels?.some((level) => journalLevels.includes(level));
    }
    return conferenceLevel === null || venue.conferenceLevel === conferenceLevel;
  });
  const empty = venues.error ? (
    <Alert tone="error" title={venues.error} />
  ) : venues.data?.length ? (
    <Empty title={`没有符合筛选条件的${kindLabel}`} />
  ) : (
    <Empty title={query ? `没有符合搜索条件的${kindLabel}` : `暂无${kindLabel}`} />
  );
  const toolbar = (
    <Toolbar
      aria-label={`${kindLabel}操作`}
      search={<DataTable.Search label={searchLabel} placeholder={searchLabel} />}
      start={kind === "journal" ? (
        <Select
          label="等级"
          placeholder="等级"
          mode="multiple"
          clearable
          options={journalLevelOptions}
          value={journalLevels}
          onValueChange={(levels) => {
            setJournalLevels(levels);
            setPage(1);
          }}
        />
      ) : (
        <Select
          label="等级"
          placeholder="等级"
          clearable
          options={conferenceLevelOptions}
          value={conferenceLevel}
          onValueChange={(level) => {
            setConferenceLevel(level);
            setPage(1);
          }}
        />
      )}
      end={manager && (
        <Button tone="accent" variant="solid" onClick={onCreate}>
          {`新建${kindLabel}`}
        </Button>
      )}
    />
  );

  return (
    <DataTable
      rowKey="id"
      dataSource={rows ?? []}
      columns={venueColumns[kind]}
      search={{
        value: search,
        onChange: (value) => setSearch([...value].slice(0, SEARCH_LENGTH_LIMIT).join("")),
      }}
      scroll={{ x: "max-content" }}
      loading={{ spinning: venues.loading, tip: `加载${kindLabel}`, delay: 150 }}
      empty={venues.loading ? "" : empty}
      pagination={{ current: page, disabled: venues.loading }}
      onTableChange={({ current = 1 }, _filters, _sorter, { action }) => {
        if (action === "paginate" || action === "sort") setPage(current);
      }}
      toolbar={toolbar}
    />
  );
}

export function VenuesPage() {
  const { session } = useSession();
  const manager = canManageResults(session?.effective);
  const [creatingKind, setCreatingKind] = useState<VenueKind | null>(null);

  return (
    <>
      <PageLayout
        title="发表刊物"
        bordered={false}
        tabs={
          <Tabs
            label="发表刊物类别"
            defaultValue="journal"
            items={[
              {
                value: "journal",
                label: "期刊",
                content: (
                  <VenueTabTable
                    kind="journal"
                    manager={manager}
                    onCreate={() => setCreatingKind("journal")}
                  />
                ),
              },
              {
                value: "conference",
                label: "会议",
                content: (
                  <VenueTabTable
                    kind="conference"
                    manager={manager}
                    onCreate={() => setCreatingKind("conference")}
                  />
                ),
              },
            ]}
          />
        }
      />
      {creatingKind && (
        <VenueDialog
          change={{ type: "createVenue", kind: creatingKind }}
          close={() => setCreatingKind(null)}
          saved={(id) => {
            setCreatingKind(null);
            if (id) navigate(`/venues/${id}`);
          }}
        />
      )}
    </>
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
  useDetailBreadcrumb(venue?.name);
  const kindLabel = venue ? venueKindLabels[venue.kind] : "刊物";

  return (
    <PageLayout
      title={venue?.name ?? "发表刊物"}
      bordered={false}
      actions={manager && venue && (
        <>
          <Button variant="outline" onClick={() => setChange({ type: "editVenue", venue })}>
            {`编辑${kindLabel}`}
          </Button>
          <Button variant="outline" tone="danger" onClick={() => setChange({ type: "deleteVenue", venue })}>
            {`删除${kindLabel}`}
          </Button>
        </>
      )}
    >
      <div className="lt-stack">
        {error ? <Alert tone="error" title={error} /> : !venue ? (
          <Spinner label="加载发表刊物" />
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
