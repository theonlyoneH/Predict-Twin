/**
 * Alert notifications outside the UI: webhook (JSON), email (SMTP) and SMS (Twilio REST API).
 *
 * Each channel has a minimum severity (default: webhook = every alert, email = warning+, SMS = critical) and the
 * notifier waits ALERT_NOTIFY_COOLDOWN_MIN (default 15) before it sends the same rule of the same machine again, so a
 * flapping alert does not flood phones. Failures are logged and never block alert handling.
 */
import nodemailer from 'nodemailer';
import type { AlertDto, AlertSeverity } from '../types';

const RANK: Record<AlertSeverity, number> = { info: 0, warning: 1, critical: 2 };

export interface NotifyConfig {
  webhookUrl?: string | null;
  webhookMin?: AlertSeverity;
  email?: { smtpUrl: string; from: string; to: string[]; min?: AlertSeverity } | null;
  sms?: { accountSid: string; authToken: string; from: string; to: string[]; min?: AlertSeverity; baseUrl?: string } | null;
  cooldownMs?: number;
  /** Link to the UI in messages, e.g. http://plant-pc:5173 */
  uiUrl?: string | null;
}

export interface Channel {
  name: string;
  min: AlertSeverity;
  send: (alert: AlertDto, machine: string) => Promise<void>;
}

const sevOk = (v: string | undefined, d: AlertSeverity): AlertSeverity => (v === 'info' || v === 'warning' || v === 'critical' ? v : d);
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function notifyConfigFromEnv(env: NodeJS.ProcessEnv = process.env): NotifyConfig {
  const emailTo = list(env.ALERT_EMAIL_TO);
  const smsTo = list(env.ALERT_SMS_TO);
  return {
    webhookUrl: env.ALERT_WEBHOOK_URL || null,
    webhookMin: sevOk(env.ALERT_WEBHOOK_MIN_SEVERITY, 'info'),
    email:
      env.SMTP_URL && emailTo.length
        ? { smtpUrl: env.SMTP_URL, from: env.ALERT_EMAIL_FROM || 'Predict-Twin <predict-twin@localhost>', to: emailTo, min: sevOk(env.ALERT_EMAIL_MIN_SEVERITY, 'warning') }
        : null,
    sms:
      env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM && smsTo.length
        ? {
            accountSid: env.TWILIO_ACCOUNT_SID,
            authToken: env.TWILIO_AUTH_TOKEN,
            from: env.TWILIO_FROM,
            to: smsTo,
            min: sevOk(env.ALERT_SMS_MIN_SEVERITY, 'critical'),
            baseUrl: env.TWILIO_BASE_URL || undefined,
          }
        : null,
    cooldownMs: (Number(env.ALERT_NOTIFY_COOLDOWN_MIN) >= 0 && env.ALERT_NOTIFY_COOLDOWN_MIN ? Number(env.ALERT_NOTIFY_COOLDOWN_MIN) : 15) * 60_000,
    uiUrl: env.UI_URL || null,
  };
}

/** One-line text used by email subjects and SMS. */
export function alertText(a: AlertDto, machine: string): string {
  const sev = a.severity === 'critical' ? 'CRITICAL' : a.severity === 'warning' ? 'Warning' : 'Info';
  return `[${sev}] ${machine}: ${a.message}`;
}

async function timed<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fn(ctrl.signal);
  } finally {
    clearTimeout(t);
  }
}

export function buildChannels(cfg: NotifyConfig): Channel[] {
  const out: Channel[] = [];
  if (cfg.webhookUrl) {
    const url = cfg.webhookUrl;
    out.push({
      name: 'webhook',
      min: cfg.webhookMin ?? 'info',
      send: (alert, machine) =>
        timed(3000, async (signal) => {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...alert, machine, text: alertText(alert, machine) }),
            signal,
          });
          if (!res.ok) throw new Error(`answered ${res.status}`);
        }),
    });
  }
  if (cfg.email) {
    const e = cfg.email;
    const transport = nodemailer.createTransport(e.smtpUrl);
    out.push({
      name: 'email',
      min: e.min ?? 'warning',
      send: async (alert, machine) => {
        const link = cfg.uiUrl ? `${cfg.uiUrl.replace(/\/$/, '')}/machines/${alert.machineId}` : null;
        const lines = [
          alertText(alert, machine),
          '',
          `Machine:   ${machine}`,
          `Rule:      ${alert.ruleId} (${alert.source})`,
          `Severity:  ${alert.severity}`,
          `Raised at: ${alert.raisedAt}`,
          alert.value != null ? `Value:     ${alert.value}${alert.threshold != null ? ` (limit ${alert.threshold})` : ''}` : null,
          link ? `\nOpen the machine: ${link}` : null,
        ].filter((l) => l != null);
        await transport.sendMail({ from: e.from, to: e.to, subject: alertText(alert, machine), text: lines.join('\n') });
      },
    });
  }
  if (cfg.sms) {
    const s = cfg.sms;
    const base = (s.baseUrl ?? 'https://api.twilio.com').replace(/\/$/, '');
    const auth = `Basic ${Buffer.from(`${s.accountSid}:${s.authToken}`).toString('base64')}`;
    out.push({
      name: 'sms',
      min: s.min ?? 'critical',
      send: async (alert, machine) => {
        const body = alertText(alert, machine).slice(0, 300);
        for (const to of s.to) {
          await timed(5000, async (signal) => {
            const res = await fetch(`${base}/2010-04-01/Accounts/${encodeURIComponent(s.accountSid)}/Messages.json`, {
              method: 'POST',
              headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ From: s.from, To: to, Body: body }).toString(),
              signal,
            });
            if (!res.ok) throw new Error(`Twilio answered ${res.status} for ${to}`);
          });
        }
      },
    });
  }
  return out;
}

export class Notifier {
  private last = new Map<string, number>();

  constructor(
    readonly channels: Channel[],
    private readonly cooldownMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Sends to every channel whose minimum severity the alert reaches. Resolves when all channels are done. */
  async notify(alert: AlertDto, machine: string): Promise<string[]> {
    const key = `${alert.machineId}:${alert.ruleId}`;
    const t = this.now();
    const prev = this.last.get(key);
    if (prev != null && t - prev < this.cooldownMs) return [];
    const due = this.channels.filter((c) => RANK[alert.severity] >= RANK[c.min]);
    if (!due.length) return [];
    this.last.set(key, t);
    const sent: string[] = [];
    await Promise.all(
      due.map(async (c) => {
        try {
          await c.send(alert, machine);
          sent.push(c.name);
        } catch (err) {
          console.warn(`[alerts] ${c.name} notification failed: ${(err as Error).message}`);
        }
      }),
    );
    return sent.sort();
  }
}
