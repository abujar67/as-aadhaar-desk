/**
 * Telegram notifications for D1-native AS Aadhaar Desk.
 * Cloudflare Pages encrypted secrets: TELEGRAM_BOT_TOKEN, TELEGRAM_ADMIN_CHAT_ID.
 * Never put credentials in browser code, GitHub, or response bodies.
 */
export async function notifyTelegram(env, event, lines = []) {
  const token = String(env?.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(env?.TELEGRAM_ADMIN_CHAT_ID || "").trim();
  if (!token || !chatId) return { configured: false, sent: false };
  const clean = value => String(value == null ? "" : value).replace(/[<>]/g, "").slice(0, 250);
  const message = ["AS AADHAAR DESK", clean(event), ...lines.map(clean)]
    .filter(Boolean).join("\n").slice(0, 3500);
  if (!message.trim()) return { configured: true, sent: false };
  try {
    const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: message, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(5000)
    });
    return { configured: true, sent: response.ok };
  } catch (_) {
    return { configured: true, sent: false };
  }
}
