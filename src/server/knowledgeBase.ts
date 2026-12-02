import fs from "node:fs";
import path from "node:path";
import { serverConfig } from "./config";
import { getLocalizedStrings, type LanguageMode } from "./language";

export interface ProductVariant {
  sku: string;
  barcode: string;
  color: string;
  storage: string;
  price: number;
  compareAtPrice: number;
  inventory: number;
  continueSellingWhenOutOfStock: boolean;
}

export interface CatalogProduct {
  title: string;
  handle: string;
  description: string;
  vendor: string;
  type: string;
  tags: string;
  status: string;
  variants: ProductVariant[];
}

export interface FaqEntry {
  id: number;
  question: string;
  answer: string;
  keywords: string[];
}

export interface BundledOrder {
  orderId: string;
  orderIdClean: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
  products: string;
  orderDate: string;
  status: string;
  trackingNumber: string | null;
}

export interface KnowledgeBase {
  shippingPolicy: string;
  returnsPolicy: string;
  faqEntries: FaqEntry[];
  products: CatalogProduct[];
  orders: BundledOrder[];
}

let cachedKb: KnowledgeBase | null = null;

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function getKnowledgeBase(): KnowledgeBase {
  if (cachedKb) return cachedKb;

  const dataDir = serverConfig.paths.data;
  const products = readJsonSafe<CatalogProduct[]>(path.join(dataDir, "products.json"), []);
  const orders = readJsonSafe<BundledOrder[]>(path.join(dataDir, "orders.json"), []);
  const faqEntries = readJsonSafe<FaqEntry[]>(path.join(dataDir, "faq.json"), []);
  const policies = readJsonSafe<{ shippingPolicy: string; returnsPolicy: string }>(
    path.join(dataDir, "policies.json"),
    { shippingPolicy: "", returnsPolicy: "" },
  );

  cachedKb = {
    shippingPolicy: policies.shippingPolicy || "",
    returnsPolicy: policies.returnsPolicy || "",
    faqEntries,
    products,
    orders,
  };

  return cachedKb;
}

/**
 * Warm, grounded fallback when all LLM providers fail or time out.
 * Never exposes stack traces or invents facts.
 */
export function buildKnowledgeBaseFallback(query: string, mode: LanguageMode): string {
  const kb = getKnowledgeBase();
  const strings = getLocalizedStrings(mode);
  const q = query.toLowerCase();

  if (/\b(ship|shipping|deliver|delivery|courier|tracking)\b/.test(q) && kb.shippingPolicy) {
    const snippet = kb.shippingPolicy.split("\n").slice(0, 6).join("\n");
    return `${strings.kbFallbackPrefix}\n\n${snippet}\n\n${strings.firstRefusal}`;
  }

  if (/\b(return|refund|exchange|warranty|wapas|waapsi)\b/.test(q) && kb.returnsPolicy) {
    const snippet = kb.returnsPolicy.split("\n").slice(0, 6).join("\n");
    return `${strings.kbFallbackPrefix}\n\n${snippet}\n\n${strings.firstRefusal}`;
  }

  const faqMatch = kb.faqEntries.find((f) =>
    f.keywords.some((kw) => q.includes(kw)),
  );
  if (faqMatch) {
    return `${strings.kbFallbackPrefix}\n\n${faqMatch.question}\n${faqMatch.answer}`;
  }

  return strings.firstRefusal;
}
