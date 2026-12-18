import { Global, Injectable, Logger, Module } from '@nestjs/common';
import nodemailer, { Transporter } from 'nodemailer';
import { env } from '../../config/env';

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string; // where the customer's answer goes (e.g. the store's support email)
  attachments?: { filename: string; content: string }[];
}

/**
 * Sends OmniDesk's own emails (invites, password reset, CSAT surveys) over SMTP.
 * Without SMTP_HOST in .env nothing is sent: the email is printed in the log instead,
 * so on a laptop you can still open the links.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private readonly transport: Transporter | null = env.smtpHost
    ? nodemailer.createTransport({
        host: env.smtpHost,
        port: env.smtpPort,
        secure: env.smtpSecure,
        auth: env.smtpUser ? { user: env.smtpUser, pass: env.smtpPassword } : undefined,
      })
    : null;

  /** The last emails (newest last). Used by the tests, and handy when there is no SMTP. */
  readonly recent: Email[] = [];

  async send(email: Email) {
    this.recent.push(email);
    if (this.recent.length > 50) this.recent.shift();

    if (!this.transport) {
      this.log.log(`(no SMTP_HOST: not sent) To: ${email.to} | ${email.subject}\n${email.text}`);
      return;
    }
    await this.transport.sendMail({ from: env.mailFrom, ...email });
  }
}

// Global: any module can send an email
@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
