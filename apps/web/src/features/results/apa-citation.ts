export interface ApaAuthorInput {
  personId: string;
  name: string;
  nameEn: string | null;
  corresponding: boolean;
}

export interface ApaPublicationInput {
  title: string;
  language: "zh" | "en" | null;
  publicationMonth: string | null;
  editionYear: number | null;
  venueKind: "journal" | "conference" | null;
  venueName: string | null;
  venueLabel: string | null;
  publisher: string | null;
  volume: string | null;
  issue: string | null;
  pages: string | null;
  doi: string | null;
  authors: ApaAuthorInput[];
}

export type ApaCitationSegment =
  | { kind: "text"; text: string }
  | { kind: "italic"; text: string }
  | { kind: "author"; personId: string; text: string; corresponding: boolean }
  | { kind: "title"; text: string }
  | { kind: "doi"; text: string; href: string };

const CJK_RE = /[\u4e00-\u9fff]/;

export function resolveCitationLanguage(pub: Pick<ApaPublicationInput, "language" | "title">): "zh" | "en" {
  if (pub.language === "zh" || pub.language === "en") return pub.language;
  return CJK_RE.test(pub.title) ? "zh" : "en";
}

function normalizeSurname(surname: string): string {
  if (/^[A-Z]+$/.test(surname)) {
    return surname.charAt(0) + surname.slice(1).toLowerCase();
  }
  return surname;
}

function formatInitials(givenTokens: string[]): string {
  return givenTokens
    .map((token) =>
      token
        .split("-")
        .filter(Boolean)
        .map((part) => `${part.charAt(0).toUpperCase()}.`)
        .join("-"),
    )
    .filter(Boolean)
    .join(" ");
}

/**
 * Format an English author name into APA 7 "Surname, F." style.
 * Supports both "Given Family" (used in LabTrack's person.name_en, e.g. "Xingjian XU", "Lijing Tong")
 * and explicit "Surname, Given" input. Falls back to the raw Chinese/display name when nameEn is absent.
 */
export function formatEnglishApaName(author: Pick<ApaAuthorInput, "name" | "nameEn">): string {
  const raw = author.nameEn?.trim();
  if (!raw) return author.name.trim();
  if (CJK_RE.test(raw)) return raw;

  if (raw.includes(",")) {
    const [familyPart, ...givenParts] = raw.split(",");
    const family = familyPart.trim();
    const givenTokens = givenParts.join(" ").trim().split(/\s+/).filter(Boolean);
    if (!family || givenTokens.length === 0) return raw;
    const initials = formatInitials(givenTokens);
    return initials ? `${normalizeSurname(family)}, ${initials}` : normalizeSurname(family);
  }

  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return raw;
  const family = tokens[tokens.length - 1];
  const givenTokens = tokens.slice(0, -1);
  const initials = formatInitials(givenTokens);
  return initials ? `${normalizeSurname(family)}, ${initials}` : normalizeSurname(family);
}

function formatAuthorListSegments(authors: ApaAuthorInput[], lang: "zh" | "en"): ApaCitationSegment[] {
  if (authors.length === 0) return [];
  const formatName = (author: ApaAuthorInput) =>
    lang === "zh" ? author.name.trim() : formatEnglishApaName(author);

  const makeAuthor = (author: ApaAuthorInput): ApaCitationSegment => ({
    kind: "author",
    personId: author.personId,
    text: formatName(author),
    corresponding: author.corresponding,
  });

  if (authors.length > 20) {
    const segments: ApaCitationSegment[] = [];
    authors.slice(0, 19).forEach((author, index) => {
      if (index > 0) segments.push({ kind: "text", text: ", " });
      segments.push(makeAuthor(author));
    });
    segments.push({ kind: "text", text: ", ... " });
    segments.push(makeAuthor(authors[authors.length - 1]));
    return segments;
  }

  const segments: ApaCitationSegment[] = [];
  authors.forEach((author, index) => {
    if (index > 0) {
      const separator = lang === "en" && index === authors.length - 1 ? ", & " : ", ";
      segments.push({ kind: "text", text: separator });
    }
    segments.push(makeAuthor(author));
  });
  return segments;
}

function normalizePageRange(raw: string): string {
  return raw.trim().replace(/(\d)\s*-\s*(\d)/g, "$1–$2");
}

export function normalizeDoiUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://doi.org/${trimmed.replace(/^doi:\s*/i, "")}`;
}

export function formatApaCitationSegments(pub: ApaPublicationInput): ApaCitationSegment[] {
  const lang = resolveCitationLanguage(pub);
  const segments: ApaCitationSegment[] = [];

  const authorSegments = formatAuthorListSegments(pub.authors, lang);
  segments.push(...authorSegments);

  const year = pub.publicationMonth?.slice(0, 4) || (pub.editionYear ? String(pub.editionYear) : null);
  const lastSegment = authorSegments[authorSegments.length - 1];
  const authorEndsWithPeriod = lastSegment?.text.endsWith(".") ?? false;

  if (authorSegments.length > 0) {
    if (year) {
      segments.push({ kind: "text", text: authorEndsWithPeriod ? ` (${year}). ` : `. (${year}). ` });
    } else {
      segments.push({ kind: "text", text: authorEndsWithPeriod ? " " : ". " });
    }
  } else if (year) {
    segments.push({ kind: "text", text: `(${year}). ` });
  }

  const title = pub.title.trim();
  segments.push({ kind: "title", text: title });
  if (!/[.?!。？！]$/.test(title)) {
    segments.push({ kind: "text", text: "." });
  }

  const venueName = pub.venueName?.trim() || pub.venueLabel?.trim() || null;
  const pages = pub.pages?.trim() ? normalizePageRange(pub.pages) : null;
  const isPageRange = pages ? /[–-]/.test(pages) : false;
  const publisher = pub.publisher?.trim().replace(/\.+$/, "") || null;

  if (pub.venueKind === "conference") {
    if (venueName) {
      const prefix = lang === "zh" && CJK_RE.test(venueName) ? " 见 " : " In ";
      segments.push({ kind: "text", text: prefix });
      segments.push({ kind: "italic", text: venueName });
      if (pages) {
        segments.push({ kind: "text", text: ` (${isPageRange ? "pp." : "p."} ${pages})` });
      }
      segments.push({ kind: "text", text: "." });
      if (publisher) {
        segments.push({ kind: "text", text: ` ${publisher}.` });
      }
    } else if (pages) {
      segments.push({ kind: "text", text: ` (${isPageRange ? "pp." : "p."} ${pages}).` });
    }
  } else if (venueName) {
    segments.push({ kind: "text", text: " " });
    segments.push({ kind: "italic", text: venueName });
    const volume = pub.volume?.trim() || null;
    const issue = pub.issue?.trim() || null;
    if (volume) {
      segments.push({ kind: "text", text: ", " });
      segments.push({ kind: "italic", text: volume });
      if (issue) {
        segments.push({ kind: "text", text: `(${issue})` });
      }
    } else if (issue) {
      segments.push({ kind: "text", text: `, (${issue})` });
    }
    if (pages) {
      segments.push({ kind: "text", text: `, ${pages}` });
    }
    segments.push({ kind: "text", text: "." });
  }

  const doi = pub.doi?.trim();
  if (doi) {
    const href = normalizeDoiUrl(doi);
    segments.push({ kind: "text", text: " " });
    segments.push({ kind: "doi", text: href, href });
  }

  return segments;
}

export function formatApaCitationText(pub: ApaPublicationInput): string {
  return formatApaCitationSegments(pub)
    .map((segment) => (segment.kind === "author" && segment.corresponding ? `${segment.text}*` : segment.text))
    .join("");
}
