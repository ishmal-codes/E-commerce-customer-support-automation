import { serverConfig } from "@/server/config";
import { getKnowledgeBase } from "@/server/knowledgeBase";
import { getLlmStatus } from "@/server/llm";
import { isShopifyConfigured } from "@/server/shopify";
import { getStorageAdapter } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const kb = getKnowledgeBase();
  const storage = getStorageAdapter();

  return Response.json({
    ok: true,
    mode: "serverless-tmp",
    storage: storage.mode,
    llm: getLlmStatus(),
    integrations: {
      geminiConfigured: Boolean(serverConfig.gemini.apiKey),
      groqConfigured: Boolean(serverConfig.groq.apiKey),
      shopifyConfigured: isShopifyConfigured(),
      discordConfigured: Boolean(
        serverConfig.escalation.discord.enabled && serverConfig.escalation.discord.webhookUrl,
      ),
      emailConfigured: Boolean(
        serverConfig.escalation.email.enabled &&
          serverConfig.escalation.email.notifyEmails.length > 0,
      ),
      deskSecretConfigured: Boolean(serverConfig.desk.secret),
    },
    knowledgeBase: {
      loaded: kb.products.length > 0 && kb.faqEntries.length > 0,
      faqEntries: kb.faqEntries.length,
      products: kb.products.length,
    },
    timestamp: new Date().toISOString(),
  });
}
