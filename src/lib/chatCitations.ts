export interface ChatSourceRef {
  filename?: string;
  citation?: string;
  page_label?: string | null;
  line_start?: number | string | null;
  line_end?: number | string | null;
}

export interface ParsedCitation {
  label: string;
  /** Full display filename (display-only; `label` stays the key value) */
  filename?: string;
  page?: string;
  /** Optional 1-based line range from the citation payload (never inferred) */
  line_start?: number;
  line_end?: number;
}

export interface ParsedAssistantMessage {
  answer: string;
  sources: string[];
  citations: ParsedCitation[];
}

const INLINE_CITATION_RE = /\[(?:Source|قطعة)\s*\d+\]/gi;
const DIGIT_CLASS = "0-9\u0660-\u0669";
const INLINE_LINE_FRAGMENT = `(?:lines?|line|الأسطر|الاسطر|أسطر|السطر|سطر)\\s*(?:من\\s*)?[${DIGIT_CLASS}]+(?:\\s*(?:[-–—]|to|إلى|الى)\\s*[${DIGIT_CLASS}]+)?`;
const INLINE_PAGE_FRAGMENT = `(?:pages?|page|p\\.|صفحات?|صفحة|صفحة|الصفحة)\\s*[:#]?\\s*[${DIGIT_CLASS}]+`;
const INLINE_PAGE_MARKER_RE = new RegExp(
  `\\[\\s*(?:${INLINE_PAGE_FRAGMENT}(?:\\s*[,;،|]\\s*${INLINE_LINE_FRAGMENT})?|${INLINE_LINE_FRAGMENT})\\s*\\]`,
  "gi",
);
const SOURCES_SECTION_RE = /\n##\s*(?:Sources|المصادر)\s*[\s\S]*$/i;
const SOURCE_TAG_RE = /Source:\s*([^\n]+)/gi;
const DOCUMENT_TAG_RE = /Document:\s*([^\n]+)/gi;
const METADATA_PIPE_RE =
  /\|\s*(?:file:\s*[^\n|]+|page\/section:\s*[^\n|]+|section\s+\d+[^|\n]*|chunk\s+\d+[^|\n]*)\s*/gi;
const PAGE_SECTION_INLINE_RE =
  /(?:page\/section:\s*[^\n]+|section\s+\d+(?:,\s*chunk\s+\d+)?|chunk\s+\d+)/gi;

/**
 * Normalize a backend page marker into the display label used by citation chips.
 * Bare numbers (e.g. `21`) become `Page 21`; existing labels such as
 * `Page 21` or localized page labels are preserved (with English
 * capitalization normalized).
 */
export function formatPageLabel(value: string | number): string {
  const raw = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!raw) return "";
  const englishPrefix = raw.match(/^page\s*[:#-]?\s*(.+)$/i);
  if (englishPrefix?.[1]?.trim()) return `Page ${englishPrefix[1].trim()}`;
  if (/^#?\s*\d+(?:\s*[-\u2013\u2014]\s*\d+)?$/.test(raw)) {
    return `Page ${raw.replace(/^#\s*/, "")}`;
  }
  return raw;
}

function normalizeFilename(name: string): string {
  return name.replace(/^["'`]+|["'`]+$/g, "").trim();
}

function extractFilenameFromLine(line: string): string | null {
  const fileMatch = line.match(/file:\s*([^\s|]+)/i);
  if (fileMatch?.[1]) return normalizeFilename(fileMatch[1]);

  const bare = line.match(
    /([^\s|]+\.(?:pdf|jpe?g|png|webp|gif|bmp|tiff?|docx?|txt|md))/i,
  );
  return bare?.[1] ? normalizeFilename(bare[1]) : null;
}

const SOURCE_LINE_METADATA_RE =
  /\||\b(?:page(?:\/section)?|section|chunk|line_start|line_end|lines?)\s*[:=#]?\s*\d/i;

function extractTaggedCitationsFromText(
  text: string,
  tagRe: RegExp,
): ParsedCitation[] {
  const out: ParsedCitation[] = [];
  for (const match of text.matchAll(tagRe)) {
    const chunk = (match[1] ?? "").trim();
    if (!chunk) continue;
    if (SOURCE_LINE_METADATA_RE.test(chunk)) {
      const parsed = parseCitationString(chunk);
      if (parsed) out.push(parsed);
      continue;
    }
    for (const part of chunk.split(/[,;]+/)) {
      const parsed = parseCitationString(part);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

function extractSourceCitationsFromText(text: string): ParsedCitation[] {
  return extractTaggedCitationsFromText(text, /Source:\s*([^\n]+)/gi);
}

function extractDocumentCitationsFromText(text: string): ParsedCitation[] {
  return extractTaggedCitationsFromText(text, /Document:\s*([^\n]+)/gi);
}

export function extractSourceFilenamesFromText(text: string): string[] {
  return extractSourceCitationsFromText(text).map((item) => item.label);
}

/** Remove residual `[Page X, Lines Y-Z]` / `[صفحة X، الأسطر Y-Z]` markers only. */
export function stripInlinePageMarkers(text: string): string {
  return text
    .replace(INLINE_PAGE_MARKER_RE, "")
    .replace(/[^\S\n]{2,}/g, " ")
    .replace(/[^\S\n]+\n/g, "\n");
}

function extractDisplayFilename(line: string): string | null {
  const fileMatch = line.match(/file:\s*([^|\n]+)/i);
  const candidate = normalizeFilename(
    fileMatch?.[1] ?? line.split("|")[0] ?? line,
  );
  if (!candidate) return null;
  const bare = candidate.match(
    /^(.*?\.(?:pdf|jpe?g|png|webp|gif|bmp|tiff?|docx?|txt|md))/i,
  );
  return bare?.[1] ? normalizeFilename(bare[1]) : null;
}

function parseOptionalLine(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : undefined;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * Extract an optional line range from citation text. Only explicitly present
 * values are returned — a missing start/end is never synthesized from the
 * other one or from chunk offsets.
 */
function parseLineRangeFromText(text: string): {
  line_start?: number;
  line_end?: number;
} {
  let lineStart: number | undefined;
  let lineEnd: number | undefined;

  const startMatch = text.match(
    /(?:^|[|,;(\s])line[_\s-]?start\s*[:=#]?\s*(\d+)/i,
  );
  const endMatch = text.match(
    /(?:^|[|,;(\s])line[_\s-]?end\s*[:=#]?\s*(\d+)/i,
  );
  if (startMatch?.[1]) lineStart = parseOptionalLine(startMatch[1]);
  if (endMatch?.[1]) lineEnd = parseOptionalLine(endMatch[1]);

  if (lineStart === undefined && lineEnd === undefined) {
    const rangeMatch = text.match(
      /(?:\b(?:lines?)|(?:الأسطر|الاسطر|السطر|سطر))\s*[:=#]?\s*(\d+)\s*(?:[-–—]|to|إلى|الى)\s*(\d+)/i,
    );
    if (rangeMatch?.[1] && rangeMatch?.[2]) {
      lineStart = parseOptionalLine(rangeMatch[1]);
      lineEnd = parseOptionalLine(rangeMatch[2]);
    } else {
      const singleMatch = text.match(
        /(?:\bline|(?:السطر|سطر))\s*[:=#]?\s*(\d+)/i,
      );
      if (singleMatch?.[1]) {
        lineStart = parseOptionalLine(singleMatch[1]);
      }
    }
  }

  return {
    ...(lineStart !== undefined ? { line_start: lineStart } : {}),
    ...(lineEnd !== undefined ? { line_end: lineEnd } : {}),
  };
}

function parseCitationString(raw: string): ParsedCitation | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const filename = extractFilenameFromLine(cleaned);
  const label =
    filename || normalizeFilename(cleaned.split("|")[0] ?? cleaned);
  if (!label) return null;
  const fullFilename = extractDisplayFilename(cleaned) ?? label;
  const pageMatch = cleaned.match(
    /(?:page\/section|page|section|chunk|\u0635\u0641\u062d\u0629|\u0635\u0641\u062d\u0647|\u0627\u0644\u0635\u0641\u062d\u0647|\u0627\u0644\u0635\u0641\u062d\u0629|\u0645\u0642\u0637\u0639|\u0642\u0637\u0639\u0629|\u0642\u0633\u0645)\s*[:#]?\s*([^\n|,;]+)/i,
  );
  const rawPage = pageMatch?.[1]?.trim();
  const page = rawPage
    ? rawPage
        .replace(
          /\s+(?:lines?|line[_\s-]?(?:start|end)|(?:الأسطر|الاسطر|السطر|سطر))\b[\s\S]*$/i,
          "",
        )
        .trim()
    : "";
  const formattedPage = page ? formatPageLabel(page) : "";
  const lines = parseLineRangeFromText(cleaned);
  return {
    label,
    filename: fullFilename,
    ...(formattedPage ? { page: formattedPage } : {}),
    ...(lines.line_start !== undefined ? { line_start: lines.line_start } : {}),
    ...(lines.line_end !== undefined ? { line_end: lines.line_end } : {}),
  };
}

export function citationFromValue(value: unknown): ParsedCitation | null {
  if (typeof value === "string") return parseCitationString(value);
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const nested =
    record.metadata && typeof record.metadata === "object"
      ? (record.metadata as Record<string, unknown>)
      : {};
  const read = (key: string): unknown => record[key] ?? nested[key];
  const primary = [
    read("filename"),
    read("file_name"),
    read("name"),
    read("title"),
    read("source"),
    read("source_filename"),
    read("file"),
    read("document"),
    read("document_name"),
    read("doc"),
  ].find((item): item is string => typeof item === "string" && item.trim().length > 0);
  const textCandidate =
    typeof read("citation") === "string"
      ? (read("citation") as string)
      : typeof read("text") === "string"
        ? (read("text") as string)
        : undefined;
  const base = primary ?? textCandidate;
  if (!base) return null;
  const primaryParsed = primary ? parseCitationString(primary) : null;
  const textParsed = textCandidate ? parseCitationString(textCandidate) : null;
  const parsed = primaryParsed ?? textParsed;
  if (!parsed) return null;

  const pageCandidates = [
    read("page_label"),
    read("page"),
    read("section"),
    read("chunk"),
    read("page_number"),
  ];
  let page =
    primaryParsed?.page ??
    textParsed?.page ??
    parsed.page;
  for (const candidate of pageCandidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      page = formatPageLabel(candidate);
      break;
    }
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      page = formatPageLabel(candidate);
      break;
    }
  }

  const explicitLineStart = parseOptionalLine(read("line_start"));
  const explicitLineEnd = parseOptionalLine(read("line_end"));
  const lineStart =
    explicitLineStart ??
    primaryParsed?.line_start ??
    textParsed?.line_start;
  const lineEnd =
    explicitLineEnd ??
    primaryParsed?.line_end ??
    textParsed?.line_end;

  const fullFilename =
    primaryParsed?.filename ??
    textParsed?.filename ??
    parsed.filename ??
    parsed.label;
  return {
    label: parsed.label,
    filename: fullFilename,
    ...(page ? { page } : {}),
    ...(lineStart !== undefined ? { line_start: lineStart } : {}),
    ...(lineEnd !== undefined ? { line_end: lineEnd } : {}),
  };
}

export function citationKey(citation: ParsedCitation): string {
  return `${citation.label.toLowerCase()}|${citation.page || ""}|${citation.line_start ?? ""}|${citation.line_end ?? ""}`;
}

function hasCitationMetadata(citation: ParsedCitation): boolean {
  return (
    Boolean(citation.page) ||
    citation.line_start !== undefined ||
    citation.line_end !== undefined
  );
}

function uniqueCitations(citations: ParsedCitation[]): ParsedCitation[] {
  const merged = new Map<string, ParsedCitation>();
  const order: string[] = [];
  for (const item of citations) {
    if (!item.label) continue;
    const key = citationKey(item);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...item });
      order.push(key);
      continue;
    }
    merged.set(key, {
      ...existing,
      filename: existing.filename || item.filename,
      ...(existing.page || !item.page ? {} : { page: item.page }),
      ...(existing.line_start !== undefined || item.line_start === undefined
        ? {}
        : { line_start: item.line_start }),
      ...(existing.line_end !== undefined || item.line_end === undefined
        ? {}
        : { line_end: item.line_end }),
    });
  }
  const items = order
    .map((key) => merged.get(key))
    .filter((item): item is ParsedCitation => Boolean(item));
  // A bare filename extracted from the answer/section heading must not sit
  // beside richer chunk metadata for the same document. Prefer payload chunks,
  // placing them at the first occurrence of the document so chip order stays
  // stable while every distinct chunk is kept.
  const richByLabel = new Map<string, ParsedCitation[]>();
  for (const item of items) {
    if (!hasCitationMetadata(item)) continue;
    const labelKey = item.label.toLowerCase();
    const existing = richByLabel.get(labelKey);
    if (existing) existing.push(item);
    else richByLabel.set(labelKey, [item]);
  }
  const out: ParsedCitation[] = [];
  const emittedRichLabels = new Set<string>();
  const seenBareLabels = new Set<string>();
  for (const item of items) {
    const labelKey = item.label.toLowerCase();
    const rich = richByLabel.get(labelKey);
    if (rich) {
      if (!emittedRichLabels.has(labelKey)) {
        emittedRichLabels.add(labelKey);
        out.push(...rich);
      }
      continue;
    }
    if (seenBareLabels.has(labelKey)) continue;
    seenBareLabels.add(labelKey);
    out.push(item);
  }
  return out;
}

function uniqueFilenames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const key = name.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function parseSourcesSection(section: string): ParsedCitation[] {
  const citations: ParsedCitation[] = [];
  for (const line of section.split("\n")) {
    const trimmed = line.replace(/^[-*•]\s*/, "").trim();
    if (!trimmed) continue;
    const name = extractFilenameFromLine(trimmed);
    if (!name) continue;
    const parsed = parseCitationString(trimmed);
    citations.push(parsed ?? { label: name, filename: name });
  }
  return citations;
}

/**
 * Heading lines that must be left verbatim. In particular, Arabic article
 * headings (`المادة`, `الباب`, `الفصل`, ...) often start with keywords that
 * resemble citation metadata and must never be stripped as citation noise.
 */
const PROTECTED_HEADING_RE =
  /^\s*(?:#{1,6}\s*)?(?:المادة|الباب|الفصل|المبحث|الفرع|القسم|المقدمة|الخاتمة)(?:\s|[:：\-–—]|$)/;
const DOCUMENT_HEADER_RE = /^\s*(?:#{1,6}\s*)?Document\s*:/i;

export interface StripCitationNoiseOptions {
  /** Strip bracketed page/line markers only when structured chips exist. */
  stripInlinePageMarkers?: boolean;
}

function stripCitationNoiseLine(
  line: string,
  protectedHeading: boolean,
  options: StripCitationNoiseOptions,
): string {
  let cleaned = line;
  if (!protectedHeading) {
    cleaned = cleaned.replace(SOURCE_TAG_RE, " ");
    cleaned = cleaned.replace(METADATA_PIPE_RE, " ");
    cleaned = cleaned.replace(PAGE_SECTION_INLINE_RE, "");
  }
  cleaned = cleaned.replace(INLINE_CITATION_RE, "");
  if (options.stripInlinePageMarkers) {
    cleaned = cleaned.replace(INLINE_PAGE_MARKER_RE, "");
  }
  return cleaned;
}

export function stripCitationNoise(
  text: string,
  options: StripCitationNoiseOptions = {},
): string {
  const withoutSection = text.replace(SOURCES_SECTION_RE, "");
  const isMarkdownHeading = (line: string) => /^\s{0,3}#{1,6}\s/.test(line);
  let cleaned = withoutSection
    .split("\n")
    .map((line) =>
      stripCitationNoiseLine(
        line,
        isMarkdownHeading(line) ||
          PROTECTED_HEADING_RE.test(line) ||
          DOCUMENT_HEADER_RE.test(line),
        options,
      ),
    )
    .join("\n");
  // Collapse horizontal whitespace only; keep paragraph breaks (\n\n) intact.
  cleaned = cleaned.replace(/[^\S\n]{2,}/g, " ");
  cleaned = cleaned.replace(/[^\S\n]+\n/g, "\n");
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n").trim();
  return cleaned;
}

export function parseAssistantMessage(
  raw: string,
  streamSources: ChatSourceRef[] = [],
  streamFilenames: string[] = [],
  citations: unknown[] = [],
): ParsedAssistantMessage {
  const text = String(raw || "");
  const sectionMatch = text.match(SOURCES_SECTION_RE);
  const sectionCitations = sectionMatch
    ? parseSourcesSection(sectionMatch[0])
    : [];

  const fromStream = streamSources
    .map((source) => citationFromValue(source))
    .filter((item): item is ParsedCitation => Boolean(item));

  const fromFilenameList = streamFilenames
    .map((name) => normalizeFilename(name))
    .filter(Boolean)
    .map((label) => ({ label }));

  const fromTextSources = [
    ...extractSourceCitationsFromText(text),
    ...extractDocumentCitationsFromText(text),
  ];

  const fromCitations = citations
    .map((value) => citationFromValue(value))
    .filter((item): item is ParsedCitation => Boolean(item));

  const allCitations = uniqueCitations([
    ...sectionCitations,
    ...fromTextSources,
    ...fromStream,
    ...fromFilenameList,
    ...fromCitations,
  ]);

  const answer = stripCitationNoise(
    sectionMatch ? text.replace(SOURCES_SECTION_RE, "") : text,
    { stripInlinePageMarkers: allCitations.length > 0 },
  );

  return {
    answer: answer.trim(),
    sources: uniqueFilenames(allCitations.map((item) => item.label)),
    citations: allCitations,
  };
}
