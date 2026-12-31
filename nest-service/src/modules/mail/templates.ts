import { Email } from './mail.service';

// The emails OmniDesk sends. Each one: a plain-text version + a simple HTML version.

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// One simple, readable HTML layout for all emails
function layout(title: string, paragraphs: string[], button?: { label: string; url: string }) {
  return `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#1b1f24">
  <h2 style="font-size:18px">${escape(title)}</h2>
  ${paragraphs.map((p) => `<p style="font-size:14px;line-height:1.5">${escape(p)}</p>`).join('\n  ')}
  ${button ? `<p><a href="${escape(button.url)}" style="display:inline-block;background:#18181b;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-size:14px">${escape(button.label)}</a></p>
  <p style="font-size:12px;color:#5d6672">Or open this link: ${escape(button.url)}</p>` : ''}
</div>`;
}

export function inviteEmail(to: string, d: { storeName: string; inviterName: string; link: string }): Email {
  const title = `${d.storeName} invited you to Synexa Desk`;
  const lines = [`${d.inviterName} from ${d.storeName} invited you to join their team on Synexa Desk and help their customers.`, 'Set your password to start. The link works for 7 days.'];
  return { to, subject: title, text: `${lines.join('\n')}\n\n${d.link}`, html: layout(title, lines, { label: 'Accept invite', url: d.link }) };
}

export function addedToStoreEmail(to: string, d: { storeName: string; inviterName: string; link: string }): Email {
  const title = `${d.storeName} added you to Synexa Desk`;
  const lines = [`${d.inviterName} from ${d.storeName} added you to their team on Synexa Desk.`, 'Log in with your usual password and pick the store in the store switcher.'];
  return { to, subject: title, text: `${lines.join('\n')}\n\n${d.link}`, html: layout(title, lines, { label: 'Open Synexa Desk', url: d.link }) };
}

export function resetPasswordEmail(to: string, d: { link: string }): Email {
  const title = 'Reset your Synexa Desk password';
  const lines = ['Someone (hopefully you) asked to reset your password.', 'The link works for 1 hour. If it was not you, you can ignore this email.'];
  return { to, subject: title, text: `${lines.join('\n')}\n\n${d.link}`, html: layout(title, lines, { label: 'Choose a new password', url: d.link }) };
}

export function welcomeEmail(to: string, d: { name: string; storeName: string; link: string }): Email {
  const title = `Welcome to Synexa Desk, ${d.name}`;
  const lines = [`Your store ${d.storeName} is ready.`, 'Next: add an inbox (WhatsApp, Instagram, email or the website chat) in Settings → Inboxes.'];
  return { to, subject: title, text: `${lines.join('\n')}\n\n${d.link}`, html: layout(title, lines, { label: 'Open Synexa Desk', url: d.link }) };
}

export function notificationEmail(to: string, d: { subject: string; actor: string; body: string; link: string }): Email {
  const lines = [`${d.actor}: ${d.body}`, 'You get this email because of your notification settings (Profile settings → Notifications).'];
  return { to, subject: d.subject, text: `${lines.join('\n')}\n\n${d.link}`, html: layout(d.subject, lines, { label: 'Open My Inbox', url: d.link }) };
}

export function testEmail(to: string, d: { sentBy: string }): Email {
  const title = 'Synexa Desk test email';
  const lines = [`${d.sentBy} sent this test from Super Admin.`, 'If you can read it, your email settings (SMTP) work.'];
  return { to, subject: title, text: lines.join('\n'), html: layout(title, lines) };
}

/** Website chat → "Continue chats by email": the agent's replies the customer missed after leaving the chat */
export function chatReplyEmail(to: string, d: { storeName: string; replies: { from: string; text: string }[]; replyTo?: string; websiteUrl?: string }): Email {
  const title = `New reply from ${d.storeName}`;
  const lines = [
    'You left the chat before we could answer. Here is our reply:',
    ...d.replies.map((r) => `${r.from}: ${r.text}`),
    d.replyTo ? 'You can answer by replying to this email.' : 'You can answer by opening the chat on our website again.',
  ];
  const button = d.websiteUrl ? { label: 'Open the chat', url: d.websiteUrl } : undefined;
  return {
    to,
    subject: title,
    replyTo: d.replyTo,
    text: `${lines.join('\n\n')}${button ? `\n\n${button.url}` : ''}`,
    html: layout(title, lines, button),
  };
}
