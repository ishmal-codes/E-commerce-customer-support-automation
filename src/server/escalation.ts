import axios from "axios";
import nodemailer from "nodemailer";
import { serverConfig } from "./config";

const ESCALATION_KEYWORDS = [
  "refund", "reimbursement", "money back", "charge back", "chargeback",
  "dispute", "billing error", "overcharged", "double charged", "unauthorized charge",
  "payment failed", "payment issue", "payment problem", "not charged correctly",
  "sue", "lawsuit", "legal action", "lawyer", "attorney", "court", "regulatory",
  "consumer protection", "trading standards", "ftc", "bbb", "better business",
  "fraud", "stolen", "scam", "fake product", "counterfeit", "identity theft",
  "reported lost", "fraudulent",
  "this is unacceptable", "terrible service", "worst experience", "going viral",
  "social media", "news report", "expose you", "i demand",
  "speak to a human", "talk to a human", "talk to a person", "real person",
  "live agent", "human support", "connect me with a human", "escalate",
  "supervisor", "manager",
  // Roman Urdu & Urdu escalation phrases
  "insan se baat", "human se baat", "agent se baat", "paise wapas", "refund chahiye",
  "انسان سے بات", "ایجنٹ سے بات", "پیسے واپس",
];

const LOW_CONFIDENCE_MARKERS = [
  "i'm not sure",
  "i don't know",
  "i cannot determine",
  "i don't have enough information",
  "i'm unable to",
  "i cannot help with",
  "beyond my knowledge",
  "i'm not certain",
  "please contact",
  "you should reach out",
];

export function detectEscalation(
  userMessage: string,
  llmResponse = "",
  forceEscalate = false,
  forceReason = "forced_by_controller",
): { shouldEscalate: boolean; reason: string } {
  if (forceEscalate) {
    return { shouldEscalate: true, reason: forceReason };
  }

  const messageLower = userMessage.toLowerCase();
  const responseLower = (llmResponse || "").toLowerCase();

  const triggeredKeyword = ESCALATION_KEYWORDS.find((kw) => messageLower.includes(kw));
  if (triggeredKeyword) {
    return { shouldEscalate: true, reason: `keyword_match: "${triggeredKeyword}"` };
  }

  if (llmResponse) {
    const uncertaintyMarker = LOW_CONFIDENCE_MARKERS.find((m) => responseLower.includes(m));
    if (uncertaintyMarker) {
      return { shouldEscalate: true, reason: `low_confidence: "${uncertaintyMarker}"` };
    }
  }

  return { shouldEscalate: false, reason: "none" };
}

export async function sendEscalationNotification({
  sessionId,
  userMessage,
  reason,
  llmResponse,
}: {
  sessionId: string;
  userMessage: string;
  reason: string;
  llmResponse?: string;
}): Promise<void> {
  const timestamp = new Date().toLocaleString("en-US", { timeZone: "UTC" });
  const preview = userMessage.length > 200 ? `${userMessage.slice(0, 200)}…` : userMessage;
  const tasks: Promise<unknown>[] = [];

  if (serverConfig.escalation.discord.enabled && serverConfig.escalation.discord.webhookUrl) {
    const embed = {
      title: "🚨 Customer Escalation Required",
      color: 0xff4444,
      fields: [
        { name: "Session ID", value: sessionId, inline: true },
        { name: "Time (UTC)", value: timestamp, inline: true },
        { name: "Escalation Reason", value: reason, inline: false },
        { name: "Customer Message", value: `> ${preview}`, inline: false },
      ],
      footer: { text: `${serverConfig.store.name} — Support Bot` },
    };
    tasks.push(
      axios.post(serverConfig.escalation.discord.webhookUrl, { embeds: [embed] }, { timeout: 5000 }),
    );
  }

  if (serverConfig.escalation.email.enabled && serverConfig.escalation.email.notifyEmails.length > 0) {
    const transporter = nodemailer.createTransport({
      host: serverConfig.escalation.email.smtpHost,
      port: serverConfig.escalation.email.smtpPort,
      secure: serverConfig.escalation.email.smtpSecure,
      auth: {
        user: serverConfig.escalation.email.smtpUser,
        pass: serverConfig.escalation.email.smtpPass,
      },
    });
    const recipients = serverConfig.escalation.email.notifyEmails.join(", ");
    tasks.push(
      transporter.sendMail({
        from: `"${serverConfig.store.shortName} Support Bot" <${serverConfig.escalation.email.fromEmail}>`,
        to: recipients,
        subject: `[ESCALATION] Customer Support Required — Session ${sessionId}`,
        text: `Time (UTC): ${timestamp}\nSession: ${sessionId}\nReason: ${reason}\nMessage: ${preview}\nDraft: ${llmResponse || ""}`,
      }),
    );
  }

  if (tasks.length === 0) return;

  const results = await Promise.allSettled(tasks);
  for (const r of results) {
    if (r.status === "rejected") {
      console.error("[Escalation] Notification failed:", r.reason instanceof Error ? r.reason.message : r.reason);
    }
  }
}
