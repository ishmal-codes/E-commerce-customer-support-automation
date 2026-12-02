export type LanguageMode = "english" | "roman_urdu" | "urdu_script" | "mixed";

const URDU_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN_WORD_RE = /[a-zA-Z]{2,}/g;

const ROMAN_URDU_WORDS = new Set([
  "aap", "aapka", "aapki", "aapke", "abhi", "acha", "achha", "agar", "aur",
  "baat", "bahut", "bata", "batao", "batayein", "bataen", "bhej", "bhejo",
  "bhejein", "bheja", "bhai", "bilkul", "bohat", "chahiye", "chuka", "chuki",
  "dekh", "dekhein", "dena", "dijiye", "do", "gaya", "gayi", "gaye", "haan",
  "hai", "hain", "hoga", "hogi", "honge", "hoon", "hota", "hoti", "howa",
  "hua", "hui", "hum", "humara", "humari", "inshallah", "is", "iska", "iski",
  "jab", "janab", "ji", "ka", "kab", "kahan", "kaise", "kal", "kam", "kar",
  "karein", "karna", "karni", "karo", "ke", "kharab", "ki", "kidhar", "kis",
  "kitna", "kitne", "kitni", "ko", "koi", "kuch", "kya", "kyun", "kyunki",
  "lekin", "lena", "madad", "maherbani", "masla", "mein", "mera", "mere",
  "meri", "mil", "milega", "milegi", "milta", "milti", "mujhe", "na", "nahi",
  "nahin", "par", "pata", "pe", "phir", "pooch", "poochhna", "qeemat",
  "rabta", "raha", "rahe", "rahi", "sakta", "sakti", "sakte", "salam",
  "assalam", "se", "shukriya", "sirf", "tak", "theek", "toot", "tum",
  "waapsi", "wala", "wali", "wale", "wapas", "ya", "yaar", "yahan", "yeh",
  "zaroor", "zyada", "karden", "kardijiye", "btayen", "btaen", "kese", "kesa",
  "kahan", "kidhr", "kb", "kyu", "q", "han", "g", "nhi", "nai", "mje", "mjhe",
]);

// Common English words that overlap with Roman Urdu tokens like "is", "par", "do"
const AMBIGUOUS_EN_TOKENS = new Set(["is", "par", "do", "me", "se", "to", "in"]);

const STRONG_ENGLISH_WORDS = new Set([
  "what", "where", "when", "why", "how", "which", "who", "can", "could",
  "would", "should", "please", "thank", "thanks", "hello", "help", "order",
  "shipping", "delivery", "return", "refund", "exchange", "price", "cost",
  "product", "products", "available", "stock", "warranty", "damaged",
  "broken", "track", "tracking", "status", "policy", "store", "human",
  "agent", "speak", "talk", "need", "want", "check", "about", "with",
  "from", "have", "your", "this", "that", "there", "here", "days", "business",
  "payment", "issue", "checkout", "delay", "arrives", "coverage",
]);

function analyzeSingleText(text: string): {
  hasUrduScript: boolean;
  romanUrduHits: number;
  englishHits: number;
  latinWordCount: number;
} {
  const hasUrduScript = URDU_SCRIPT_RE.test(text);
  const words = (text.toLowerCase().match(LATIN_WORD_RE) || []).map((w) => w.toLowerCase());

  let romanUrduHits = 0;
  let englishHits = 0;

  for (const w of words) {
    if (ROMAN_URDU_WORDS.has(w) && !AMBIGUOUS_EN_TOKENS.has(w)) {
      romanUrduHits++;
    } else if (STRONG_ENGLISH_WORDS.has(w)) {
      englishHits++;
    }
  }

  return { hasUrduScript, romanUrduHits, englishHits, latinWordCount: words.length };
}

/**
 * Deterministic language & script detector for English, Roman Urdu, Urdu script, and mixed.
 * Evaluates current message first and falls back to short user history if the current turn is ambiguous (e.g. "#10240" or "yes").
 */
export function detectLanguage(
  message: string,
  recentUserMessages: string[] = [],
): LanguageMode {
  const current = analyzeSingleText(message);

  if (current.hasUrduScript) {
    // Urdu script + non-trivial English words => mixed
    return current.englishHits >= 2 ? "mixed" : "urdu_script";
  }

  if (current.romanUrduHits >= 2 && current.englishHits >= 3) {
    return "mixed";
  }

  if (current.romanUrduHits >= 1) {
    // Single Roman Urdu word alongside heavy English sentence => mixed
    if (current.englishHits >= 3 && current.romanUrduHits === 1) {
      return "mixed";
    }
    return "roman_urdu";
  }

  if (current.englishHits >= 1) {
    return "english";
  }

  // Current message is neutral/ambiguous (e.g. "#10240", "ok", "yes"): check recent history
  for (let i = recentUserMessages.length - 1; i >= 0; i--) {
    const prev = recentUserMessages[i];
    if (!prev) continue;
    const prevStats = analyzeSingleText(prev);
    if (prevStats.hasUrduScript || prevStats.romanUrduHits >= 1 || prevStats.englishHits >= 1) {
      return detectLanguage(prev, []);
    }
  }

  return "english";
}

export function buildLanguageInstruction(mode: LanguageMode): string {
  switch (mode) {
    case "roman_urdu":
      return (
        "LANGUAGE MODE: ROMAN URDU.\n" +
        'Reply strictly in natural Pakistani Roman Urdu (Latin script, respectful "aap", NEVER "tum"). ' +
        "Keep product names (e.g. iPhone 15 Pro), order numbers (#10240), prices ($899), and tracking numbers exact. " +
        "Keep it warm, concise, and conversational — not bookish."
      );
    case "urdu_script":
      return (
        "LANGUAGE MODE: URDU SCRIPT.\n" +
        'Reply strictly in natural Urdu script (نستعلیق/عربی رسم الخط, respectful "آپ", NEVER "تم"). ' +
        "Keep product names, order numbers, prices, and tracking numbers exact and readable."
      );
    case "mixed":
      return (
        "LANGUAGE MODE: MIXED (URDU + ENGLISH).\n" +
        'Mirror the customer\'s natural Urdu-English mix respectfully using "aap" (never "tum"). ' +
        "Keep product names, order numbers, prices, and tracking numbers exact."
      );
    case "english":
    default:
      return (
        "LANGUAGE MODE: ENGLISH.\n" +
        "Reply in warm, concise, natural English. Keep product names, order numbers, prices, and tracking numbers exact."
      );
  }
}

export interface LocalizedBotStrings {
  firstRefusal: string;
  handoffConfirm: string;
  handoffAccepted: string;
  alreadyEscalated: string;
  verifyOrderPrompt: string;
  liveDataCaveat: string;
  kbFallbackPrefix: string;
}

export function getLocalizedStrings(mode: LanguageMode): LocalizedBotStrings {
  switch (mode) {
    case "roman_urdu":
      return {
        firstRefusal:
          'Maaf kijiye, mujhe store ke data mein iska jawab nahi mila. Kya aap apna sawal thora wazeh kar sakte hain? Agar aap kisi human specialist se baat karna chahein to "talk to a human" likh dein.',
        handoffConfirm:
          "Maaf kijiye, mujhe abhi bhi store data mein iski pakki maloomat nahi mili. Kya aap chahte hain ke main aapko human specialist se connect kar doon? (yes / no)",
        handoffAccepted:
          "Bilkul — maine aapko human specialist se connect kar diya hai. Wo yeh poori chat dekh sakte hain aur yahin reply karenge.",
        alreadyEscalated:
          "Shukriya — aapka message seedha hamari care team ke paas chala gaya hai, wo yahin chat mein reply karenge.",
        verifyOrderPrompt:
          "Aapke order ki details share karne se pehle, baraye meharbani apna order number aur apna email address ya phone number verify kar dein.",
        liveDataCaveat:
          "Note: Live Shopify system abhi reachable nahi hai, is liye yeh details store ke offline order record se dikhayi ja rahi hain.",
        kbFallbackPrefix:
          "Abhi AI assistant temporarily busy hai, lekin store ke record ke mutabiq yeh maloomat hazir hai:",
      };
    case "urdu_script":
      return {
        firstRefusal:
          'معاف کیجیے، مجھے اسٹور کے ڈیٹا میں اس سوال کا جواب نہیں ملا۔ کیا آپ اپنا سوال تھوڑا واضح کر سکتے ہیں؟ اگر آپ کسی انسانی نمائندے سے بات کرنا چاہیں تو "talk to a human" لکھ دیں۔',
        handoffConfirm:
          "معاف کیجیے، مجھے ابھی بھی اسٹور کے ڈیٹا میں اس کی مکمل معلومات نہیں ملی۔ کیا آپ چاہتے ہیں کہ میں آپ کو انسانی نمائندے سے جوڑ دوں؟ (yes / no)",
        handoffAccepted:
          "جی بالکل — میں نے آپ کو انسانی نمائندے سے جوڑ دیا ہے۔ وہ یہ پوری گفتگو دیکھ سکتے ہیں اور یہیں جواب دیں گے۔",
        alreadyEscalated:
          "شکریہ — آپ کا پیغام ہماری کیئر ٹیم کو بھیج دیا گیا ہے، وہ یہیں چیٹ میں جواب دیں گے۔",
        verifyOrderPrompt:
          "آپ کے آرڈر کی تفصیلات بتانے سے پہلے، براہِ کرم اپنا آرڈر نمبر اور ای میل ایڈریس یا فون نمبر تصدیق کر دیں۔",
        liveDataCaveat:
          "نوٹ: لائیو شاپائف سسٹم اس وقت دستیاب نہیں ہے، اس لیے یہ تفصیلات اسٹور کے آف لائن ریکارڈ سے دی جا رہی ہیں۔",
        kbFallbackPrefix:
          "اس وقت اے آئی اسسٹنٹ مصروف ہے، لیکن اسٹور کے ریکارڈ کے مطابق یہ معلومات حاضر ہیں:",
      };
    case "mixed":
      return {
        firstRefusal:
          'Sorry, mujhe store data mein iska exact answer nahi mila. Kya aap apna question thora rephrase kar sakte hain? Agar aap human agent se baat karna chahein to "talk to a human" likh dein.',
        handoffConfirm:
          "Sorry, mujhe abhi bhi store data mein iski confirmed details nahi mili. Kya main aapko human specialist se connect kar doon? (yes / no)",
        handoffAccepted:
          "Sure — maine aapko human specialist se connect kar diya hai. Wo poori conversation dekh sakte hain aur yahin reply karenge.",
        alreadyEscalated:
          "Thanks — aapka message care team ko forward ho gaya hai, wo yahin chat mein reply karenge.",
        verifyOrderPrompt:
          "Order details share karne se pehle, please apna order number aur registered email ya phone number confirm kar dein.",
        liveDataCaveat:
          "Note: Live Shopify connection abhi available nahi hai, is liye yeh details store ke offline order record se share ki ja rahi hain.",
        kbFallbackPrefix:
          "AI service abhi busy hai, lekin store data ke mutabiq yeh info available hai:",
      };
    case "english":
    default:
      return {
        firstRefusal:
          "I couldn't find an answer to that in our store data. Could you rephrase your question? " +
          'If you\'d rather speak with a person, just say "talk to a human".',
        handoffConfirm:
          "I still can't answer that confidently from our store data. " +
          "Would you like me to connect you with a human specialist? (yes / no)",
        handoffAccepted:
          "Of course — I've connected you with a human specialist. " +
          "They can see this whole conversation and will reply right here.",
        alreadyEscalated:
          "Thanks — that's gone straight to the care team and they'll reply right here in the chat.",
        verifyOrderPrompt:
          "To protect your privacy, please share your order number along with the email address or phone number on the order.",
        liveDataCaveat:
          "Note: Live Shopify order sync is currently unavailable, so this status is from our offline store record and may not reflect real-time updates.",
        kbFallbackPrefix:
          "Our AI assistant is temporarily busy, but here is what I found in our store data:",
      };
  }
}
