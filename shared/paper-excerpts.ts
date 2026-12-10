import type { PaperExcerptSource, PaperMeta, ProjectPaper } from "./types.ts";

export const PAPER_BODY_LIMIT = 30000;
export const PAPER_ABSTRACT_LIMIT = 20000;

type PaperSource = Pick<PaperMeta, "abstract" | "doi"> & Pick<ProjectPaper, "arxivId">;
type ExcerptSection = PaperExcerptSource & { text: string };

export function paperExcerptSections(paper: PaperSource, body?: string): ExcerptSection[] {
  const doi = paper.doi?.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
  const arxivId = paper.arxivId?.trim();
  const url = doi && /^10\.\d{4,9}\/\S+$/i.test(doi)
    ? `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`
    : arxivId && /^\d{4}\.\d{4,5}(v\d+)?$/.test(arxivId)
      ? `https://arxiv.org/abs/${arxivId}`
      : undefined;
  const sections: ExcerptSection[] = [];
  if (paper.abstract?.trim()) {
    sections.push({ section: "abstract", text: paper.abstract.slice(0, PAPER_ABSTRACT_LIMIT), url });
  }
  if (body?.trim()) sections.push({ section: "body", text: body.slice(0, PAPER_BODY_LIMIT), url });
  return sections;
}

export function showPaperExcerptSections(sections: ExcerptSection[]): string {
  return sections.map((section) =>
    `${section.section === "abstract" ? "摘要" : "正文片段"}：\n${section.text}`
  ).join("\n\n") || "（未提供摘要或正文）";
}

function normalizeSpacing(text: string): string {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim();
}

export function verifyPaperExcerpt(
  candidate: unknown,
  sections: ExcerptSection[]
): { excerpt?: string; excerptSource?: PaperExcerptSource } {
  if (typeof candidate !== "string") return {};
  const text = normalizeSpacing(candidate);
  if (!text) return {};
  const unquoted = text.replace(/^(?:"([\s\S]*)"|“([\s\S]*)”|「([\s\S]*)」)$/u, "$1$2$3").trim();
  for (const quote of new Set([text, unquoted])) {
    if (!quote || !/[\p{L}\p{N}]/u.test(quote)) continue;
    for (const { text: source, section, url } of sections) {
      if (normalizeSpacing(source).includes(quote)) {
        return { excerpt: quote.slice(0, 800), excerptSource: { section, url } };
      }
    }
  }
  return {};
}
