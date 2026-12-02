import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";

const ROOT = process.cwd();
const DOCS_DIR = path.join(ROOT, "docs");
const DATA_DIR = path.join(ROOT, "data");

function parseProductCatalog(filePath: string) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  const rows = parse(raw, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
  }) as Record<string, string>[];

  const products: Array<{
    title: string;
    handle: string;
    description: string;
    vendor: string;
    type: string;
    tags: string;
    status: string;
    variants: Array<{
      sku: string;
      barcode: string;
      color: string;
      storage: string;
      price: number;
      compareAtPrice: number;
      inventory: number;
      continueSellingWhenOutOfStock: boolean;
    }>;
  }> = [];

  let current: (typeof products)[number] | null = null;

  for (const row of rows) {
    const titleValue = row["Title"] || row["\uFEFFTitle"] || "";
    if (titleValue && titleValue.trim() !== "") {
      current = {
        title: titleValue.trim(),
        handle: row["URL handle"]?.trim() || "",
        description: row["Description"]?.trim() || "",
        vendor: row["Vendor"]?.trim() || "Apple",
        type: row["Type"]?.trim() || "",
        tags: row["Tags"]?.trim() || "",
        status: row["Status"]?.trim() || "Active",
        variants: [],
      };
      products.push(current);
    }

    if (!current) continue;

    current.variants.push({
      sku: row["SKU"]?.trim() || "",
      barcode: row["Barcode"]?.trim() || "",
      color: row["Option1 value"]?.trim() || "",
      storage: row["Option2 value"]?.trim() || "",
      price: parseFloat(row["Price"] || "0") || 0,
      compareAtPrice: parseFloat(row["Compare-at price"] || "0") || 0,
      inventory: parseInt(row["Inventory quantity"] || "0", 10) || 0,
      continueSellingWhenOutOfStock: row["Continue selling when out of stock"] === "true",
    });
  }

  return products;
}

function parseCustomerOrders(filePath: string) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  const rows = parse(raw, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  }) as Record<string, string>[];

  return rows.map((row) => {
    const orderId = (row["Order ID"] || "").trim();
    const orderIdClean = orderId.replace(/^#/, "").trim();
    const customerName = (row["Customer Name"] || "").trim();
    // Derive deterministic demo verification email/phone when CSV omits them
    const slug = customerName.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "");
    const email = (row["Email"] || row["Customer Email"] || `${slug}@example.com`).trim().toLowerCase();
    const phone = (row["Phone"] || "").trim();

    return {
      orderId,
      orderIdClean,
      customerName,
      customerEmail: email,
      customerPhone: phone || null,
      products: (row["Product(s) Ordered"] || "").trim(),
      orderDate: (row["Order Date"] || "").trim(),
      status: (row["Status"] || "").trim(),
      trackingNumber: (row["Tracking Number"] || "").trim() || null,
    };
  });
}

function parseFaq(rawText: string) {
  const entries: Array<{ id: number; question: string; answer: string; keywords: string[] }> = [];
  const blocks = rawText.split(/\r?\n(?=\d+\.\s)/);

  for (const block of blocks) {
    const lines = block
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) continue;

    const match = lines[0]?.match(/^\d+\.\s+(.+)/);
    if (!match) continue;

    const question = match[1].trim();
    const answer = lines.slice(1).join(" ").trim();
    if (!question || !answer) continue;

    const keywords = question
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, "")
      .split(" ")
      .filter((w) => w.length > 3);

    entries.push({ id: entries.length + 1, question, answer, keywords });
  }

  return entries;
}

function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const products = parseProductCatalog(path.join(DOCS_DIR, "product_catalog.csv"));
  const orders = parseCustomerOrders(path.join(DOCS_DIR, "Customer_Orders.csv"));
  const faq = parseFaq(fs.readFileSync(path.join(DOCS_DIR, "FAQ.txt"), "utf8"));
  const shippingPolicy = fs.readFileSync(path.join(DOCS_DIR, "Shipping_Policy.txt"), "utf8").trim();
  const returnsPolicy = fs
    .readFileSync(path.join(DOCS_DIR, "Returns_and_Exchange_Policy.txt"), "utf8")
    .trim();

  fs.writeFileSync(path.join(DATA_DIR, "products.json"), JSON.stringify(products, null, 2));
  fs.writeFileSync(path.join(DATA_DIR, "orders.json"), JSON.stringify(orders, null, 2));
  fs.writeFileSync(path.join(DATA_DIR, "faq.json"), JSON.stringify(faq, null, 2));
  fs.writeFileSync(
    path.join(DATA_DIR, "policies.json"),
    JSON.stringify({ shippingPolicy, returnsPolicy }, null, 2),
  );

  console.log(
    `Built /data JSON: ${products.length} products, ${orders.length} orders, ${faq.length} FAQ entries.`,
  );
}

main();
