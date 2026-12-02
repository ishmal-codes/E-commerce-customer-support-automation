import { getKnowledgeBase } from "./knowledgeBase";

export function extractNumbers(text: string): Array<{ raw: string; value: number }> {
  const matches = text.match(/\$?\d[\d,]*(?:\.\d+)?/g) || [];
  return matches.map((m) => ({
    raw: m,
    value: Math.round(parseFloat(m.replace(/[$,]/g, "")) * 100) / 100,
  }));
}

function isBenignNumber(num: { raw: string; value: number }, responseText: string): boolean {
  const year = new Date().getFullYear();
  if (Number.isInteger(num.value) && num.value >= year - 2 && num.value <= year + 2) {
    return true;
  }
  return new RegExp(`(^|\\n)\\s*${num.raw.replace(/\$/g, "\\$")}[.).:]`).test(responseText);
}

export function validateGrounding(
  responseText: string,
  { contextText, products }: { contextText: string; products: Array<{ title: string }> },
): { ok: boolean; violations: string[] } {
  const violations: string[] = [];
  if (!responseText || !responseText.trim()) {
    return { ok: false, violations: ["empty response"] };
  }

  const contextNumbers = new Set(extractNumbers(contextText).map((n) => n.value));
  for (const num of extractNumbers(responseText)) {
    if (isBenignNumber(num, responseText)) continue;
    if (!contextNumbers.has(num.value)) {
      violations.push(`number not in context: "${num.raw}"`);
    }
  }

  const { products: catalog } = getKnowledgeBase();
  const allowedTitles = (products || []).map((p) => p.title.toLowerCase());
  const responseLower = responseText.toLowerCase();

  for (const p of catalog) {
    if (!responseLower.includes(p.title.toLowerCase())) continue;
    if (!allowedTitles.includes(p.title.toLowerCase())) {
      violations.push(`references a product that was not retrieved: "${p.title}"`);
    }
  }

  return { ok: violations.length === 0, violations };
}
