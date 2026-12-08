import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  DataList,
  DataTable,
  Empty,
  Input,
  Link,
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
import type { components } from "@labtrack/api-client";
import { useSession } from "../auth/session";
import { navigate } from "../../lib/navigation";
import { ConferenceEditionSelect } from "./PublicationVenueSelect";
import { canManageResults } from "./access";
import { VenueDialog, type VenueChange } from "./VenueDialog";
import { useVenueDetail, useVenueList, venueKindLabels, type VenueKind, type VenueListItem } from "./venues";
import { useDetailBreadcrumb } from "../../layout/breadcrumbs";

const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_LENGTH_LIMIT = 200;
const JOURNAL_SEARCH_LABEL = "搜索期刊名称或简称";

const journalLevelLabels: Record<components["schemas"]["JournalLevel"], string> = {
  CCF_A: "CCF-A",
  CCF_B: "CCF-B",
  CCF_C: "CCF-C",
  SCI_I: "SCI I",
  SCI_II: "SCI II",
  SCI_III: "SCI III",
  SCI_IV: "SCI IV",
  CSCD_CORE: "CSCD核心",
  CSCD_EXTEND: "CSCD扩展",
  CORE: "北大核心",
  EI: "EI期刊",
  OTHER: "其他",
};

const journalLevelOptions = Object.entries(journalLevelLabels).map(([value, label]) => ({ value, label }));

const journalColumns: DataTableColumn<VenueListItem>[] = [
  {
    key: "name",
    title: "期刊名称",
    render: (_, journal) => <Link href={`/venues/${journal.id}`}>{journal.name}</Link>,
  },
  {
    key: "journalLevels",
    title: "等级",
    render: (_, journal) => journal.journalLevels?.map((level) => journalLevelLabels[level]).join(" · ") || "—",
  },
  {
    key: "acceptedPublicationCount",
    title: "已录用",
    align: "right",
    sorter: (a, b) => (a.acceptedPublicationCount ?? 0) - (b.acceptedPublicationCount ?? 0),
    sortDirections: ["descend", "ascend"],
    render: (_, journal) => journal.acceptedPublicationCount ?? 0,
  },
];

function VenueTabList({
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
  const [selectedLevels, setSelectedLevels] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const venues = useVenueList(kind, query);
  const kindLabel = venueKindLabels[kind];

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

  const changeSearch = (value: string) => setSearch([...value].slice(0, SEARCH_LENGTH_LIMIT).join(""));
  const empty = venues.error ? (
    <Alert tone="error" title={venues.error} />
  ) : (
    <Empty title={query ? `没有符合搜索条件的${kindLabel}` : `暂无${kindLabel}`} />
  );
  const toolbar = (
    <Toolbar
      aria-label={`${kindLabel}操作`}
      controlStyle="default"
      search={kind === "journal" ? (
        <Input
          aria-label={JOURNAL_SEARCH_LABEL}
          placeholder={JOURNAL_SEARCH_LABEL}
          allowClear
          value={search}
          onChange={(event) => changeSearch(event.target.value)}
        />
      ) : (
        <DataList.Search label="搜索会议名称" placeholder="搜索会议名称" />
      )}
      start={kind === "journal" && (
        <Select
          label="等级"
          placeholder="等级"
          mode="multiple"
          clearable
          options={journalLevelOptions}
          value={selectedLevels}
          onValueChange={(levels) => {
            setSelectedLevels(levels);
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

  if (kind === "journal") {
    const journals = selectedLevels.length
      ? venues.data?.filter((journal) => journal.journalLevels?.some((level) => selectedLevels.includes(level)))
      : venues.data;
    const journalEmpty = venues.data?.length ? <Empty title="没有符合筛选条件的期刊" /> : empty;
    return (
      <DataTable
        rowKey="id"
        dataSource={journals ?? []}
        columns={journalColumns}
        scroll={{ x: "max-content" }}
        loading={{ spinning: venues.loading, tip: "加载期刊", delay: 150 }}
        empty={venues.loading ? "" : journalEmpty}
        pagination={{ current: page, pageSize: 10, disabled: venues.loading }}
        onTableChange={({ current = 1 }) => setPage(current)}
        toolbar={toolbar}
      />
    );
  }

  return (
    <DataList
      className="lt-venue-list"
      items={venues.data ?? []}
      getKey={(venue) => venue.id}
      getLabel={(venue) => venue.name}
      loading={venues.loading}
      empty={empty}
      search={{ value: search, onChange: changeSearch }}
      pagination={venues.data && { page, pageSize: 10, onPageChange: setPage }}
      toolbar={toolbar}
      renderItem={(venue) => (
        <DataList.Item
          title={
            <Link href={`/venues/${venue.id}`}>
              <Text strong>{venue.name}</Text>
            </Link>
          }
        />
      )}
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
                  <VenueTabList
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
                  <VenueTabList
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
