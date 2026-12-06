import assert from "node:assert/strict";
import test from "node:test";
import {
  formatApaCitationSegments,
  formatApaCitationText,
  formatEnglishApaName,
  normalizeDoiUrl,
  type ApaPublicationInput,
} from "../src/features/results/apa-citation.ts";

function basePaper(overrides: Partial<ApaPublicationInput> = {}): ApaPublicationInput {
  return {
    title: "Sample English Title",
    language: "en",
    publicationMonth: "2025-07",
    editionYear: null,
    venueKind: "journal",
    venueName: "Electronics",
    venueLabel: "Electronics",
    publisher: null,
    volume: null,
    issue: null,
    pages: null,
    doi: null,
    authors: [],
    ...overrides,
  };
}

test("formatEnglishApaName parses Given Family names and normalizes all-caps surnames", () => {
  assert.equal(formatEnglishApaName({ name: "徐行健", nameEn: "Xingjian XU" }), "Xu, X.");
  assert.equal(formatEnglishApaName({ name: "孟繁军", nameEn: "Fanjun MENG" }), "Meng, F.");
  assert.equal(formatEnglishApaName({ name: "仝丽静", nameEn: "Lijing Tong" }), "Tong, L.");
  assert.equal(formatEnglishApaName({ name: "测试作者", nameEn: "John Alan McDonald" }), "McDonald, J. A.");
  assert.equal(formatEnglishApaName({ name: "连字符作者", nameEn: "Xing-Jian Xu" }), "Xu, X.-J.");
  assert.equal(formatEnglishApaName({ name: "逗号作者", nameEn: "XU, Xingjian" }), "Xu, X.");
  assert.equal(formatEnglishApaName({ name: "无英文名", nameEn: null }), "无英文名");
});

test("English journal article formats in APA 7 with italics on venue and volume", () => {
  const paper = basePaper({
    title: "Knowledge mining of Interactions between Drugs",
    language: "en",
    publicationMonth: "2023-01",
    venueKind: "journal",
    venueName: "Electronics",
    volume: "12",
    issue: "2",
    pages: "311",
    doi: "10.3390/electronics12020311",
    authors: [
      { personId: "p1", name: "徐行健", nameEn: "Xingjian XU", corresponding: true },
      { personId: "p2", name: "孙丽郡", nameEn: "Lijun Sun", corresponding: false },
      { personId: "p3", name: "孟繁军", nameEn: "Fanjun MENG", corresponding: false },
    ],
  });

  assert.equal(
    formatApaCitationText(paper),
    "Xu, X.*, Sun, L., & Meng, F. (2023). Knowledge mining of Interactions between Drugs. Electronics, 12(2), 311. https://doi.org/10.3390/electronics12020311",
  );

  const segments = formatApaCitationSegments(paper);
  const italics = segments.filter((s) => s.kind === "italic").map((s) => s.text);
  assert.deepEqual(italics, ["Electronics", "12"]);
  const doi = segments.find((s) => s.kind === "doi");
  assert.deepEqual(doi, {
    kind: "doi",
    text: "https://doi.org/10.3390/electronics12020311",
    href: "https://doi.org/10.3390/electronics12020311",
  });
});

test("English conference paper uses In, pp., publisher and DOI", () => {
  const fullConference = basePaper({
    title: "A Hierarchical Prompt-Enhanced Mix-up Model",
    language: "en",
    publicationMonth: "2025-07",
    editionYear: 2025,
    venueKind: "conference",
    venueName: "International Conference on Intelligent Computing",
    publisher: "Singapore: Springer Nature Singapore",
    pages: "65-76",
    doi: "10.1007/978-981-95-0020-8_6",
    authors: [
      { personId: "p1", name: "段苏桓", nameEn: "Suhuan Duan", corresponding: false },
      { personId: "p2", name: "孟繁军", nameEn: "Fanjun MENG", corresponding: true },
    ],
  });

  assert.equal(
    formatApaCitationText(fullConference),
    "Duan, S., & Meng, F.* (2025). A Hierarchical Prompt-Enhanced Mix-up Model. In International Conference on Intelligent Computing (pp. 65–76). Singapore: Springer Nature Singapore. https://doi.org/10.1007/978-981-95-0020-8_6",
  );

  const minimalConference = basePaper({
    title: "MultiTEmb: Multi-Scale Embeddings for Temporal KG Completion",
    language: "en",
    publicationMonth: null,
    editionYear: 2025,
    venueKind: "conference",
    venueName: "International Conference on Knowledge Science, Engineering and Management",
    publisher: null,
    pages: null,
    doi: null,
    authors: [
      { personId: "p1", name: "陈俊宇", nameEn: "Junyu Chen", corresponding: false },
      { personId: "p2", name: "徐行健", nameEn: "Xingjian XU", corresponding: false },
      { personId: "p3", name: "孟繁军", nameEn: "Fanjun MENG", corresponding: true },
    ],
  });

  assert.equal(
    formatApaCitationText(minimalConference),
    "Chen, J., Xu, X., & Meng, F.* (2025). MultiTEmb: Multi-Scale Embeddings for Temporal KG Completion. In International Conference on Knowledge Science, Engineering and Management.",
  );
});

test("Chinese journal article uses Chinese names joined by commas without ampersand", () => {
  const paper = basePaper({
    title: "选择式机器阅读理解综述",
    language: "zh",
    publicationMonth: "2022-06",
    venueKind: "journal",
    venueName: "计算机应用研究",
    volume: "39",
    issue: "6",
    pages: "1622-1632",
    doi: "10.19734/j.issn.1001-3695.2021.11.0589",
    authors: [
      { personId: "p1", name: "贺吉飞", nameEn: "Jifei He", corresponding: false },
      { personId: "p2", name: "徐行健", nameEn: "Xingjian XU", corresponding: false },
      { personId: "p3", name: "孟繁军", nameEn: "Fanjun MENG", corresponding: true },
    ],
  });

  assert.equal(
    formatApaCitationText(paper),
    "贺吉飞, 徐行健, 孟繁军*. (2022). 选择式机器阅读理解综述. 计算机应用研究, 39(6), 1622–1632. https://doi.org/10.19734/j.issn.1001-3695.2021.11.0589",
  );
});

test("fallback language detection, >20 authors ellipsis, missing year and DOI normalization", () => {
  const inferredZh = basePaper({
    title: "课程知识图谱构建技术研究综述",
    language: null,
    publicationMonth: "2024-07",
    venueKind: "journal",
    venueName: "计算机工程",
    pages: "1-25",
    authors: [
      { personId: "p1", name: "徐行健", nameEn: "Xingjian XU", corresponding: true },
    ],
  });
  assert.equal(
    formatApaCitationText(inferredZh),
    "徐行健*. (2024). 课程知识图谱构建技术研究综述. 计算机工程, 1–25.",
  );

  const manyAuthors = Array.from({ length: 22 }, (_, i) => ({
    personId: `p${i + 1}`,
    name: `作者${i + 1}`,
    nameEn: `First${i + 1} Last${i + 1}`,
    corresponding: false,
  }));
  const ellipsisPaper = basePaper({
    title: "Large Collaboration Study",
    language: "en",
    publicationMonth: null,
    editionYear: null,
    venueKind: "journal",
    venueName: "Nature",
    authors: manyAuthors,
  });
  const text = formatApaCitationText(ellipsisPaper);
  assert.match(text, /^Last1, F\., .*Last19, F\., \.\.\. Last22, F\. Large Collaboration Study\. Nature\.$/);
  assert.ok(!text.includes("&"));

  assert.equal(normalizeDoiUrl("10.1000/abc"), "https://doi.org/10.1000/abc");
  assert.equal(normalizeDoiUrl("doi: 10.1000/abc"), "https://doi.org/10.1000/abc");
  assert.equal(normalizeDoiUrl("https://doi.org/10.1000/abc"), "https://doi.org/10.1000/abc");
});
