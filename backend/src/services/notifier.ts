import type { SystemAlert } from '@vps-metrics/shared';

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? '';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID ?? '';
const WEBHOOK_URL = process.env.ALERT_WEBHOOK_URL ?? '';

// Don't spam the same alert type/level more than once every 10 minutes.
const COOLDOWN_MS = 10 * 60 * 1000;
const lastSent = new Map<string, number>();

async function sendTelegram(text: string): Promise<void> {
  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text,
      disable_web_page_preview: true,
    }),
  });
  if (!res.ok) {
    console.error('[Notifier] Telegram error:', res.status, await res.text());
  }
}

async function sendWebhook(alert: SystemAlert, text: string): Promise<void> {
  const res = await fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, alert, source: 'vps-metrics' }),
  });
  if (!res.ok) {
    console.error('[Notifier] Webhook error:', res.status, await res.text());
  }
}

/**
 * Sends alerts through Telegram and/or a generic webhook (if configured).
 * Both channels are optional: when no env var is set this is a no-op.
 */
export function notifyAlerts(alerts: SystemAlert[]): void {
  if (alerts.length === 0) return;
  if (!TELEGRAM_BOT_TOKEN && !WEBHOOK_URL) return;

  for (const alert of alerts) {
    const key = `${alert.type}:${alert.level}`;
    const now = Date.now();
    if (now - (lastSent.get(key) ?? 0) < COOLDOWN_MS) continue;
    lastSent.set(key, now);

    const text = `[vps-metrics] ${alert.level.toUpperCase()} ${alert.type.toUpperCase()}: ${alert.message}`;

    if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
      void sendTelegram(text).catch((e) => console.error('[Notifier] Telegram failed:', e));
    }
    if (WEBHOOK_URL) {
      void sendWebhook(alert, text).catch((e) => console.error('[Notifier] Webhook failed:', e));
    }
  }
}
