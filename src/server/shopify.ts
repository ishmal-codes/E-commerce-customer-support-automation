import axios, { AxiosError, type AxiosInstance } from "axios";
import { serverConfig } from "./config";
import { getKnowledgeBase } from "./knowledgeBase";

export interface NormalizedOrder {
  orderId: string;
  orderIdClean: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  products: string;
  orderDate: string;
  status: string;
  fulfillmentStatus: string;
  financialStatus: string;
  trackingNumber: string | null;
  trackingUrls: string[];
  source: "shopify" | "offline_json";
  isLive: boolean;
}

interface ShopifyOrderRaw {
  name: string;
  email?: string;
  phone?: string;
  created_at?: string;
  fulfillment_status?: string | null;
  financial_status?: string | null;
  line_items?: Array<{ title: string; variant_title?: string; quantity: number }>;
  fulfillments?: Array<{ tracking_numbers?: string[]; tracking_urls?: string[] }>;
  customer?: { first_name?: string; last_name?: string; email?: string; phone?: string };
}

export function isShopifyConfigured(): boolean {
  return Boolean(serverConfig.shopify.adminApiToken && serverConfig.shopify.storeDomain);
}

export function mapFulfillmentStatus(
  fulfillment?: string | null,
  financial?: string | null,
): string {
  if (financial === "refunded") return "Refunded";
  if (financial === "partially_refunded") return "Partially Refunded";
  if (!fulfillment || fulfillment === "unfulfilled") return "Processing";
  if (fulfillment === "partial") return "Partially Shipped";
  if (fulfillment === "fulfilled") return "Shipped / Fulfilled";
  if (fulfillment === "restocked") return "Returned & Restocked";
  return fulfillment.charAt(0).toUpperCase() + fulfillment.slice(1);
}

export function normaliseShopifyOrder(raw: ShopifyOrderRaw): NormalizedOrder {
  const lineItems = (raw.line_items || [])
    .map((li) => `${li.title}${li.variant_title ? ` (${li.variant_title})` : ""} × ${li.quantity}`)
    .join("; ");

  const tracking = raw.fulfillments?.flatMap((f) => f.tracking_numbers || []) ?? [];
  const trackingUrls = raw.fulfillments?.flatMap((f) => f.tracking_urls || []) ?? [];

  const first = raw.customer?.first_name || "";
  const last = raw.customer?.last_name || "";
  const customerName = `${first} ${last}`.trim() || "Guest";

  return {
    orderId: raw.name,
    orderIdClean: raw.name.replace(/^#/, ""),
    customerName,
    customerEmail: (raw.email || raw.customer?.email || "").trim().toLowerCase() || null,
    customerPhone: (raw.phone || raw.customer?.phone || "").trim() || null,
    products: lineItems || "Unknown",
    orderDate: raw.created_at ? new Date(raw.created_at).toLocaleDateString("en-US") : "Unknown",
    status: mapFulfillmentStatus(raw.fulfillment_status, raw.financial_status),
    fulfillmentStatus: raw.fulfillment_status || "unfulfilled",
    financialStatus: raw.financial_status || "unknown",
    trackingNumber: tracking[0] || null,
    trackingUrls,
    source: "shopify",
    isLive: true,
  };
}

function normalizePhoneDigits(phone: string): string {
  return phone.replace(/\D/g, "").slice(-10);
}

/**
 * Requires email OR phone match before exposing order PII/status.
 */
export function verifyOrderAccess(
  order: Pick<NormalizedOrder, "customerEmail" | "customerPhone">,
  verification: { email?: string; phone?: string },
): boolean {
  const providedEmail = (verification.email || "").trim().toLowerCase();
  const providedPhone = normalizePhoneDigits(verification.phone || "");

  if (providedEmail && order.customerEmail && providedEmail === order.customerEmail.toLowerCase()) {
    return true;
  }
  if (
    providedPhone.length >= 7 &&
    order.customerPhone &&
    normalizePhoneDigits(order.customerPhone) === providedPhone
  ) {
    return true;
  }
  return false;
}

function createShopifyClient(): AxiosInstance {
  return axios.create({
    baseURL: `https://${serverConfig.shopify.storeDomain}/admin/api/${serverConfig.shopify.apiVersion}`,
    headers: {
      "X-Shopify-Access-Token": serverConfig.shopify.adminApiToken,
      "Content-Type": "application/json",
    },
    timeout: 4000,
  });
}

function shouldRetry(err: unknown): boolean {
  const axiosErr = err as AxiosError | undefined;
  const status = axiosErr?.response?.status;
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  return axiosErr?.code === "ECONNABORTED" || axiosErr?.code === "ETIMEDOUT";
}

export async function withShopifyRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !shouldRetry(err)) {
        throw err;
      }
      const delayMs = 250 * 2 ** attempt;
      attempt++;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

export async function getShopifyOrderById(
  orderId: string,
  clientOverride?: AxiosInstance,
): Promise<NormalizedOrder | null> {
  if (!clientOverride && !isShopifyConfigured()) return null;

  const client = clientOverride ?? createShopifyClient();
  const name = orderId.startsWith("#") ? orderId : `#${orderId}`;

  const response = await withShopifyRetry(() =>
    client.get<{ orders?: ShopifyOrderRaw[] }>("/orders.json", {
      params: {
        name,
        status: "any",
        fields:
          "id,name,email,phone,created_at,fulfillment_status,financial_status,line_items,fulfillments,customer",
        limit: 1,
      },
    }),
  );

  const orders = response.data?.orders;
  if (!orders || orders.length === 0) return null;
  return normaliseShopifyOrder(orders[0]!);
}

export function getOfflineOrderById(orderId: string): NormalizedOrder | null {
  const clean = orderId.replace(/^#/, "").trim();
  const kb = getKnowledgeBase();
  const raw = kb.orders.find((o) => o.orderIdClean === clean);
  if (!raw) return null;

  return {
    orderId: raw.orderId,
    orderIdClean: raw.orderIdClean,
    customerName: raw.customerName,
    customerEmail: raw.customerEmail || null,
    customerPhone: raw.customerPhone || null,
    products: raw.products,
    orderDate: raw.orderDate,
    status: raw.status,
    fulfillmentStatus: raw.status,
    financialStatus: "paid",
    trackingNumber: raw.trackingNumber,
    trackingUrls: [],
    source: "offline_json",
    isLive: false,
  };
}
