import { serverConfig } from "./config";
import { getKnowledgeBase, type CatalogProduct } from "./knowledgeBase";
import {
  getOfflineOrderById,
  getShopifyOrderById,
  isShopifyConfigured,
  verifyOrderAccess,
} from "./shopify";

const STOPWORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "do", "does", "did", "have",
  "has", "had", "i", "you", "we", "they", "he", "she", "it", "me", "my",
  "your", "our", "to", "of", "in", "on", "for", "with", "and", "or", "at",
  "by", "from", "can", "could", "will", "would", "should", "shall", "may",
  "this", "that", "these", "those", "there", "here", "what", "which", "who",
  "whom", "how", "why", "when", "where", "about", "want", "need", "please",
  "show", "tell", "get", "buy", "look", "looking", "i'm", "im", "id", "buying",
]);

const QUERY_SYNONYMS: Record<string, string[]> = {
  buds: ["earbuds", "airpods"],
  earbud: ["earbuds", "airpods"],
  headphone: ["headphones", "airpods"],
  phone: ["iphone"],
  smartphone: ["iphone"],
  laptop: ["macbook"],
  notebook: ["macbook"],
  charger: ["adapter", "charging"],
  wire: ["cable"],
  installment: ["financing"],
  emi: ["financing"],
};

function normalizeText(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/['\u2019]s\b/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stem(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("sses")) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function tokenize(text: string): string[] {
  return normalizeText(text)
    .split(" ")
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
}

function cleanToken(t: string): string {
  return String(t || "").toLowerCase().replace(/['"\u2019]+$/, "");
}

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 1) return 2;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array<number>(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[m]![n]!;
}

function tokenMatches(queryToken: string, targetToken: string): boolean {
  const q = cleanToken(queryToken);
  const t = cleanToken(targetToken);
  if (!q || !t) return false;
  if (t === q) return true;
  if (t === stem(q) || stem(t) === stem(q)) return true;
  if (q.length >= 7 && t.length >= 7 && editDistance(q, t) <= 1) return true;
  const shorter = q.length < t.length ? q : t;
  const longer = q.length < t.length ? t : q;
  return shorter.length >= 4 && longer.startsWith(shorter) && shorter.length >= longer.length * 0.6;
}

function productSummary(p: CatalogProduct) {
  return {
    product_id: p.handle,
    name: p.title,
    category: p.type || null,
    description: p.description || null,
    tags: p.tags || null,
    in_stock: (p.variants || []).some((v) => v.inventory > 0),
    variants: (p.variants || []).map((v) => ({
      name: [v.color, v.storage].filter(Boolean).join(" / ") || "Default",
      price: v.price,
      in_stock: v.inventory > 0,
      stock_qty: v.inventory,
    })),
  };
}

function buildProductIndex() {
  return getKnowledgeBase().products.map((p) => {
    const titleTerms = tokenize(p.title || "");
    const handleTerms = normalizeText(p.handle || "").split(" ").filter(Boolean);
    const tagTerms = (p.tags || "").split(",").flatMap((t) => tokenize(t));
    const typeTerms = tokenize(p.type || "");
    const strongTerms = [...new Set([...titleTerms, ...handleTerms, ...tagTerms, ...typeTerms])];
    const descTerms = tokenize(p.description || "");
    return { product: p, strongTerms, descTerms };
  });
}

function searchProducts({ query }: { query?: string }) {
  const index = buildProductIndex();
  const queryTokens = tokenize(query || "");
  const expanded = [
    ...new Set([...queryTokens, ...queryTokens.flatMap((t) => QUERY_SYNONYMS[stem(t)] || [])]),
  ];

  if (expanded.length === 0) return { matches: [], note: "The search query was empty." };

  const scored: Array<{ product: CatalogProduct; score: number }> = [];
  for (const { product, strongTerms, descTerms } of index) {
    let strongHits = 0;
    for (const qt of expanded) {
      if (strongTerms.some((t) => tokenMatches(qt, t))) strongHits++;
    }
    if (strongHits === 0) continue;
    let descHits = 0;
    for (const qt of expanded) {
      if (descTerms.some((t) => tokenMatches(qt, t))) descHits++;
    }
    scored.push({ product, score: strongHits * 2 + descHits * 0.5 });
  }

  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) {
    return {
      matches: [],
      note: `No products matched "${query}". The catalog genuinely has no match — do not invent products or prices.`,
    };
  }

  const best = scored[0]!.score;
  const kept = scored.filter((s) => s.score >= best * 0.6).slice(0, 5);
  return { matches: kept.map((s) => productSummary(s.product)) };
}

function getProductDetails({ product_id }: { product_id?: string }) {
  const id = normalizeText(product_id || "").replace(/\s+/g, "-");
  const found = getKnowledgeBase().products.find(
    (p) => p.handle === id || p.handle === normalizeText(product_id || ""),
  );
  if (!found) {
    return {
      found: false,
      product_id: product_id || "",
      note: "This product_id does not exist in the catalog. Use search_products first.",
    };
  }
  return { found: true, product: productSummary(found) };
}

function extremePriceProducts(direction: "max" | "min") {
  const products = getKnowledgeBase().products;
  let bestPrice = direction === "max" ? -Infinity : Infinity;
  for (const p of products) {
    for (const v of p.variants || []) {
      if (v.price == null) continue;
      if (direction === "max" ? v.price > bestPrice : v.price < bestPrice) bestPrice = v.price;
    }
  }
  if (!Number.isFinite(bestPrice)) return { found: false, note: "No priced products in catalog." };

  const winners = [];
  for (const p of products) {
    const priced = (p.variants || []).filter((v) => v.price === bestPrice);
    if (priced.length) {
      winners.push({
        product_id: p.handle,
        name: p.title,
        priced_variants: priced.map((v) => ({
          name: [v.color, v.storage].filter(Boolean).join(" / ") || "Default",
          price: v.price,
          in_stock: v.inventory > 0,
        })),
        in_stock: priced.some((v) => v.inventory > 0),
      });
    }
  }
  return { price: bestPrice, products: winners };
}

function getProductsInStock() {
  const inStock = getKnowledgeBase()
    .products.filter((p) => (p.variants || []).some((v) => v.inventory > 0))
    .map((p) => {
      const prices = (p.variants || []).map((v) => v.price).filter((x) => x != null);
      return {
        product_id: p.handle,
        name: p.title,
        starting_price: prices.length ? Math.min(...prices) : null,
      };
    });
  return { count: inStock.length, products: inStock };
}

async function getOrderStatus({
  order_id,
  email,
  phone,
}: {
  order_id?: string;
  email?: string;
  phone?: string;
}) {
  const id = String(order_id || "").replace(/[#\s]/g, "");
  if (!id) {
    return {
      found: false,
      note: "No order_id was provided. Ask the customer for their order number and email or phone number.",
    };
  }

  let order = null;
  let liveLookupFailed = false;

  if (isShopifyConfigured()) {
    try {
      order = await getShopifyOrderById(id);
    } catch {
      liveLookupFailed = true;
    }
  }

  if (!order) {
    order = getOfflineOrderById(id);
  }

  if (!order) {
    return {
      found: false,
      order_id: id,
      note: `Order #${id} was not found. Do not guess its status — tell the customer honestly and offer human handoff.`,
    };
  }

  // Verification gate: require email or phone match before revealing order details
  if (!email && !phone) {
    return {
      found: true,
      verification_required: true,
      order_id: order.orderId,
      note: "Order exists, but customer email or phone number is required to verify identity before sharing order details.",
    };
  }

  if (!verifyOrderAccess(order, { email, phone })) {
    return {
      found: true,
      verification_failed: true,
      order_id: order.orderId,
      note: "The provided email or phone number does not match our record for this order. Do not reveal order details; ask them to double-check or offer human support.",
    };
  }

  return {
    found: true,
    verified: true,
    source: order.source,
    is_live: order.isLive,
    note: !order.isLive
      ? liveLookupFailed
        ? "Live Shopify lookup failed; returned from offline store record and may not reflect real-time changes."
        : "Shopify live sync is not configured; returned from offline store record."
      : undefined,
    order: {
      orderId: order.orderId,
      products: order.products,
      orderDate: order.orderDate,
      status: order.status,
      trackingNumber: order.trackingNumber,
    },
  };
}

function getPolicy({ topic }: { topic?: string }) {
  const kb = getKnowledgeBase();
  const rawTokens = tokenize(topic || "");
  const topicTokens = [
    ...new Set([...rawTokens, ...rawTokens.flatMap((t) => QUERY_SYNONYMS[stem(t)] || [])]),
  ];
  if (!rawTokens.length) return { found: false, available_topics: ["shipping", "returns", "faq"] };

  const sections: Array<Record<string, unknown>> = [];

  const SHIPPING_WORDS = [
    "ship", "shipping", "delivery", "deliver", "dispatch", "postage",
    "courier", "arrive", "arrival", "carrier", "tracking",
  ];
  if (topicTokens.some((t) => SHIPPING_WORDS.some((w) => tokenMatches(t, w)))) {
    sections.push({ section: "shipping_policy", content: kb.shippingPolicy });
  }

  const RETURNS_WORDS = [
    "return", "refund", "exchange", "cancel", "warranty", "money",
    "back", "replace", "replacement", "damaged", "broken", "wrong",
  ];
  if (topicTokens.some((t) => RETURNS_WORDS.some((w) => tokenMatches(t, w)))) {
    sections.push({ section: "returns_policy", content: kb.returnsPolicy });
  }

  const hits = [];
  for (const faq of kb.faqEntries || []) {
    const haystack = normalizeText(`${faq.question} ${faq.answer}`);
    const faqTokens = haystack.split(" ").filter(Boolean);
    let matched = 0;
    for (const qt of topicTokens) {
      if (faqTokens.some((ft) => tokenMatches(qt, ft))) matched++;
    }
    const threshold = rawTokens.length >= 2 ? 2 : 1;
    if (matched >= threshold) hits.push({ question: faq.question, answer: faq.answer });
  }
  if (hits.length) sections.push({ section: "faq", entries: hits.slice(0, 3) });

  if (!sections.length) {
    return {
      found: false,
      note: `No policy or FAQ entry matched "${topic}". Do not invent a policy — say so honestly and offer a human agent.`,
      available_topics: ["shipping", "returns", "faq"],
    };
  }
  return { found: true, sections };
}

function getStoreInfo() {
  return {
    store_name: serverConfig.store.name,
    support_email: serverConfig.store.supportEmail,
  };
}

export const TOOL_DEFINITIONS = [
  {
    name: "search_products",
    description:
      "Search the store catalog by keyword. Returns up to 5 matching products with prices and stock.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: 'Product keywords, e.g. "AirPods" or "iPhone 15"' },
      },
      required: ["query"],
    },
  },
  {
    name: "get_product_details",
    description: "Get full details (description, variants, prices, stock) by product_id.",
    parameters: {
      type: "object",
      properties: {
        product_id: { type: "string", description: 'Product handle, e.g. "iphone-15-pro"' },
      },
      required: ["product_id"],
    },
  },
  {
    name: "get_highest_priced_product",
    description: "Get the most expensive product in the catalog.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_lowest_priced_product",
    description: "Get the cheapest product in the catalog.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_products_in_stock",
    description: "List all products currently in stock with starting prices.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_order_status",
    description:
      "Look up a customer order by order_id. Requires customer email or phone for identity verification before revealing order details.",
    parameters: {
      type: "object",
      properties: {
        order_id: { type: "string", description: 'Order number from the user, e.g. "10240"' },
        email: { type: "string", description: "Customer email address for verification" },
        phone: { type: "string", description: "Customer phone number for verification" },
      },
      required: ["order_id"],
    },
  },
  {
    name: "get_policy",
    description: "Look up shipping, returns/refunds/exchange, warranty, and FAQ entries.",
    parameters: {
      type: "object",
      properties: {
        topic: { type: "string", description: 'Policy topic keywords, e.g. "return window"' },
      },
      required: ["topic"],
    },
  },
  {
    name: "get_store_info",
    description: "Get store metadata: store name and support email.",
    parameters: { type: "object", properties: {} },
  },
];

export function toGroqTools() {
  return TOOL_DEFINITIONS.map((def) => ({ type: "function" as const, function: def }));
}

export async function executeTool(name: string, args: Record<string, unknown> = {}) {
  try {
    switch (name) {
      case "search_products":
        return searchProducts({ query: String(args.query || "") });
      case "get_product_details":
        return getProductDetails({ product_id: String(args.product_id || "") });
      case "get_highest_priced_product":
        return extremePriceProducts("max");
      case "get_lowest_priced_product":
        return extremePriceProducts("min");
      case "get_products_in_stock":
        return getProductsInStock();
      case "get_order_status":
        return await getOrderStatus({
          order_id: args.order_id ? String(args.order_id) : undefined,
          email: args.email ? String(args.email) : undefined,
          phone: args.phone ? String(args.phone) : undefined,
        });
      case "get_policy":
        return getPolicy({ topic: String(args.topic || "") });
      case "get_store_info":
        return getStoreInfo();
      default:
        return { error: `Unknown tool "${name}".` };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { error: `Tool ${name} failed: ${msg}. Do not guess the answer.` };
  }
}

export function summarizeToolResult(name: string, result: Record<string, unknown>): string {
  if (!result || typeof result !== "object") return "no result";
  if (result.error) return `error: ${String(result.error)}`;
  switch (name) {
    case "search_products": {
      const matches = Array.isArray(result.matches) ? result.matches : [];
      return matches.length
        ? `${matches.length} match(es): ${matches.map((m: { name?: string }) => m.name).join("; ")}`
        : "no matches";
    }
    case "get_product_details":
      return result.found ? String((result.product as { name?: string })?.name || "found") : "not found";
    case "get_highest_priced_product":
    case "get_lowest_priced_product": {
      const products = Array.isArray(result.products) ? result.products : [];
      return products.length
        ? `${products.map((p: { name?: string }) => p.name).join("; ")} @ $${String(result.price)}`
        : "none";
    }
    case "get_products_in_stock":
      return `${String(result.count ?? 0)} in stock`;
    case "get_order_status":
      if (!result.found) return "order not found";
      if (result.verification_required) return "verification required";
      if (result.verification_failed) return "verification failed";
      return `#${String((result.order as { orderId?: string })?.orderId || "").replace(/^#/, "")} — ${String((result.order as { status?: string })?.status || "found")} (${String(result.source)})`;
    case "get_policy": {
      const sections = Array.isArray(result.sections) ? result.sections : [];
      return result.found
        ? `matched: ${sections.map((s: { section?: string }) => s.section).join(", ")}`
        : "no policy match";
    }
    case "get_store_info":
      return String(result.store_name || "store info");
    default:
      return "ok";
  }
}

export function extractProductsFromResult(result: Record<string, unknown>): Array<{ title: string }> {
  if (!result || typeof result !== "object") return [];
  const out: Array<{ title: string }> = [];
  if (Array.isArray(result.matches)) {
    for (const m of result.matches) {
      if (m && typeof m === "object" && "name" in m) out.push({ title: String(m.name) });
    }
  }
  if (result.product && typeof result.product === "object" && "name" in result.product) {
    out.push({ title: String((result.product as { name: string }).name) });
  }
  if (Array.isArray(result.products)) {
    for (const p of result.products) {
      if (p && typeof p === "object" && "name" in p) out.push({ title: String(p.name) });
    }
  }
  return out;
}
