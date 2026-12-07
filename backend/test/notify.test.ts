import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alertText, buildChannels, Notifier, notifyConfigFromEnv, type Channel } from '../src/alerts/notify';
import type { AlertDto, AlertSeverity } from '../src/types';

const alert = (severity: AlertSeverity, ruleId = 'AI_HEALTH_LOW', machineId = 1): AlertDto => ({
  id: 1,
  machineId,
  ruleId,
  severity,
  status: 'active',
  source: 'ai',
  message: 'Health below 50 %',
  value: 42,
  threshold: 50,
  raisedAt: '2026-12-07T10:00:00.000Z',
  acknowledgedAt: null,
  acknowledgedBy: null,
  resolvedAt: null,
  resolvedReason: null,
});

const fake = (name: string, min: AlertSeverity, log: string[]): Channel => ({ name, min, send: async (a) => void log.push(`${name}:${a.ruleId}`) });

describe('Notifier', () => {
  it('routes by severity and respects the cooldown per machine + rule', async () => {
    let now = 0;
    const log: string[] = [];
    const n = new Notifier([fake('webhook', 'info', log), fake('email', 'warning', log), fake('sms', 'critical', log)], 60_000, () => now);
    expect(await n.notify(alert('info', 'A'), 'M1')).toEqual(['webhook']);
    expect(await n.notify(alert('warning', 'B'), 'M1')).toEqual(['email', 'webhook']);
    expect(await n.notify(alert('critical', 'C'), 'M1')).toEqual(['email', 'sms', 'webhook']);
    expect(await n.notify(alert('critical', 'C'), 'M1')).toEqual([]); // cooldown
    expect(await n.notify(alert('critical', 'C', 2), 'M2')).toHaveLength(3); // other machine
    now = 61_000;
    expect(await n.notify(alert('critical', 'C'), 'M1')).toHaveLength(3);
  });

  it('keeps going when one channel fails', async () => {
    const log: string[] = [];
    const bad: Channel = { name: 'email', min: 'info', send: async () => Promise.reject(new Error('smtp down')) };
    const n = new Notifier([bad, fake('webhook', 'info', log)], 0);
    expect(await n.notify(alert('critical'), 'M1')).toEqual(['webhook']);
  });

  it('reads the environment', () => {
    expect(buildChannels(notifyConfigFromEnv({}))).toEqual([]);
    const cfg = notifyConfigFromEnv({
      ALERT_WEBHOOK_URL: 'http://x',
      SMTP_URL: 'smtp://localhost:25',
      ALERT_EMAIL_TO: 'a@x.test, b@x.test',
      TWILIO_ACCOUNT_SID: 'AC1',
      TWILIO_AUTH_TOKEN: 't',
      TWILIO_FROM: '+100',
      ALERT_SMS_TO: '+200',
      ALERT_NOTIFY_COOLDOWN_MIN: '5',
    });
    expect(cfg.email?.to).toEqual(['a@x.test', 'b@x.test']);
    expect(cfg.cooldownMs).toBe(300_000);
    expect(buildChannels(cfg).map((c) => `${c.name}:${c.min}`)).toEqual(['webhook:info', 'email:warning', 'sms:critical']);
  });
});

describe('channels against local fake servers', () => {
  const requests: { url: string; auth?: string; body: string }[] = [];
  const mails: string[] = [];
  let web: http.Server;
  let smtp: net.Server;
  let webUrl = '';
  let smtpPort = 0;

  beforeAll(async () => {
    web = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        requests.push({ url: req.url ?? '', auth: req.headers.authorization, body });
        res.writeHead(req.url?.includes('Messages.json') ? 201 : 200, { 'Content-Type': 'application/json' }).end('{}');
      });
    });
    web.listen(0);
    await new Promise((r) => web.once('listening', r));
    webUrl = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;

    // Minimal SMTP server: enough of RFC 5321 for nodemailer without TLS.
    smtp = net.createServer((sock) => {
      let data = false;
      let buf = '';
      let mail = '';
      sock.write('220 fake ESMTP\r\n');
      sock.on('data', (chunk) => {
        buf += chunk.toString();
        let i: number;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (data) {
            if (line === '.') {
              data = false;
              mails.push(mail);
              mail = '';
              sock.write('250 OK queued\r\n');
            } else mail += `${line}\n`;
            continue;
          }
          const cmd = line.slice(0, 4).toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 fake\r\n');
          else if (cmd === 'DATA') {
            data = true;
            sock.write('354 go\r\n');
          } else if (cmd === 'QUIT') sock.end('221 bye\r\n');
          else sock.write('250 OK\r\n');
        }
      });
    });
    smtp.listen(0);
    await new Promise((r) => smtp.once('listening', r));
    smtpPort = (smtp.address() as AddressInfo).port;
  });
  afterAll(() => {
    web.close();
    smtp.close();
  });

  it('sends webhook JSON, an email and a Twilio SMS', async () => {
    const channels = buildChannels({
      webhookUrl: `${webUrl}/hook`,
      email: { smtpUrl: `smtp://127.0.0.1:${smtpPort}?ignoreTLS=true`, from: 'pt@x.test', to: ['ops@x.test'] },
      sms: { accountSid: 'AC123', authToken: 'tok', from: '+15550001', to: ['+15550002'], baseUrl: webUrl },
      uiUrl: 'http://plant:5173',
    });
    const sent = await new Notifier(channels, 0).notify(alert('critical'), 'PUMP-7');
    expect(sent).toEqual(['email', 'sms', 'webhook']);

    const hook = requests.find((r) => r.url === '/hook')!;
    expect(JSON.parse(hook.body)).toMatchObject({ ruleId: 'AI_HEALTH_LOW', machine: 'PUMP-7', text: alertText(alert('critical'), 'PUMP-7') });

    const sms = requests.find((r) => r.url === '/2010-04-01/Accounts/AC123/Messages.json')!;
    expect(sms.auth).toBe(`Basic ${Buffer.from('AC123:tok').toString('base64')}`);
    const form = new URLSearchParams(sms.body);
    expect(form.get('To')).toBe('+15550002');
    expect(form.get('Body')).toBe('[CRITICAL] PUMP-7: Health below 50 %');

    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain('Subject: [CRITICAL] PUMP-7: Health below 50 %');
    expect(mails[0]).toContain('http://plant:5173/machines/1');
  });
});
