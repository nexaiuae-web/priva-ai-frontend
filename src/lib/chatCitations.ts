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
const SOURCES_SECTION_RE = /\n##\s*(?:Sources|المصادر)\s*[\s\S]*$/i;
const SOURCE_TAG_RE = /Source:\s*([^\n]+)/gi;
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

export function extractSourceFilenamesFromText(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/Source:\s*([^\n]+)/gi)) {
    const chunk = match[1] ?? "";
    for (const part of chunk.split(/[,;]+/)) {
      const name = normalizeFilename(part);
      if (name) out.push(name);
    }
  }
  return out;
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
  const page = pageMatch?.[1]?.trim();
  const formattedPage = page ? formatPageLabel(page) : "";
  return formattedPage
    ? { label, filename: fullFilename, page: formattedPage }
    : { label, filename: fullFilename };
}

export function citationFromValue(value: unknown): ParsedCitation | null {
  if (typeof value === "string") return parseCitationString(value);
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const primary = [
    record.filename,
    record.name,
    record.title,
    record.source,
    record.file,
    record.document,
    record.doc,
  ].find((item): item is string => typeof item === "string" && item.trim().length > 0);
  const textCandidate =
    typeof record.citation === "string"
      ? record.citation
      : typeof record.text === "string"
        ? record.text
        : undefined;
  const base = primary ?? textCandidate;
  if (!base) return null;
  const parsed = parseCitationString(base);
  if (!parsed) return null;
  const pageCandidates = [
    record.page_label,
    record.page,
    record.section,
    record.chunk,
    record.page_number,
  ];
  let page = parsed.page;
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
  const lineStart = parseOptionalLine(record.line_start);
  const lineEnd = parseOptionalLine(record.line_end);
  const fullFilename = parsed.filename ?? parsed.label;
  return {
    label: parsed.label,
    filename: fullFilename,
    ...(page ? { page } : {}),
    ...(lineStart !== undefined ? { line_start: lineStart } : {}),
    ...(lineEnd !== undefined ? { line_end: lineEnd } : {}),
  };
}

function uniqueCitations(citations: ParsedCitation[]): ParsedCitation[] {
  const seen = new Set<string>();
  const out: ParsedCitation[] = [];
  for (const item of citations) {
    const key = `${item.label.toLowerCase()}|${item.page || ""}|${item.line_start ?? ""}|${item.line_end ?? ""}`;
    if (!item.label || seen.has(key)) continue;
    seen.add(key);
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

function parseSourcesSection(section: string): string[] {
  const filenames: string[] = [];
  for (const line of section.split("\n")) {
    const trimmed = line.replace(/^[-*•]\s*/, "").trim();
    if (!trimmed) continue;
    const name = extractFilenameFromLine(trimmed);
    if (name) filenames.push(name);
  }
  return filenames;
}

export function stripCitationNoise(text: string): string {
  let cleaned = text.replace(SOURCES_SECTION_RE, "");
  cleaned = cleaned.replace(SOURCE_TAG_RE, " ");
  cleaned = cleaned.replace(INLINE_CITATION_RE, "");
  cleaned = cleaned.replace(METADATA_PIPE_RE, " ");
  cleaned = cleaned.replace(PAGE_SECTION_INLINE_RE, "");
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
  const sectionFilenames = sectionMatch
    ? parseSourcesSection(sectionMatch[0])
    : [];

  const fromStream = streamSources
    .map((source) => citationFromValue(source))
    .filter((item): item is ParsedCitation => Boolean(item));

  const fromFilenameList = streamFilenames
    .map((name) => normalizeFilename(name))
    .filter(Boolean)
    .map((label) => ({ label }));

  const fromTextSources = extractSourceFilenamesFromText(text).map(
    (label) => ({ label }),
  );

  const fromCitations = citations
    .map((value) => citationFromValue(value))
    .filter((item): item is ParsedCitation => Boolean(item));

  const allCitations = uniqueCitations([
    ...sectionFilenames.map((label) => ({ label })),
    ...fromTextSources,
    ...fromStream,
    ...fromFilenameList,
    ...fromCitations,
  ]);

  const answer = stripCitationNoise(
    sectionMatch ? text.replace(SOURCES_SECTION_RE, "") : text,
  );

  return {
    answer: answer.trim(),
    sources: uniqueFilenames(allCitations.map((item) => item.label)),
    citations: allCitations,
  };
}
