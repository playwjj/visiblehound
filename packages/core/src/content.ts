import { countUnits, type PageFacts } from './page.ts';

/** Measurable proxies for group B. They approximate semantics; the report says so. */

const QUESTION = /[?？]\s*$|^(how|what|why|when|where|who|which|can|does|do|is|are|should|will)\b|如何|怎么|怎样|怎麼|为什么|為什麼|为何|什么是|是什么|什麼|哪些|哪个|哪里|是否|多少|吗$|呢$/i;
const DANGLING = /^(this|that|these|those|it|they|he|she|such|here|as (mentioned|noted) above)\b|^(这|那|它|他们|她|其|此|上述|如上|以上|該|這)/i;
const FACT = /\d[\d,.]*\s?(%|％|[a-z]{1,4}\b|[年月日号元万亿个件人次倍天小时分钟米克吨])?|《[^》]{1,40}》/gi;

export function questionShare(page: PageFacts): number {
  const headings = page.headings.filter((h) => h !== page.h1[0]);
  return headings.length ? headings.filter((h) => QUESTION.test(h)).length / headings.length : 0;
}

export function isSelfContained(paragraph: string): boolean {
  const n = countUnits(paragraph);
  return n >= 20 && n <= 160 && !DANGLING.test(paragraph);
}

export function selfContainedShare(page: PageFacts): number {
  return page.sections.length ? page.sections.filter((s) => isSelfContained(s.firstParagraph)).length / page.sections.length : 0;
}

/** Verifiable facts (figures, dates, named works) per 100 words. */
export function factDensity(page: PageFacts): number {
  const units = countUnits(page.text);
  return units ? ((page.text.match(FACT)?.length ?? 0) / units) * 100 : 0;
}
