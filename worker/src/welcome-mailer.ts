/*
 * Copyright (c) 2026 Cole Siegel. All rights reserved. All source code, backend logic,
 * schemas, and related materials belong exclusively to Cole Siegel. No license,
 * transfer, or right to copy, modify, or redistribute is granted without express
 * written agreement from Cole Siegel.
 */
// Adapts app/src/welcome-email.ts's Mailer interface onto a Cloudflare Email Sending ("send_email") binding.
// env is a plain Record<string, unknown> (see index.ts's Env), so the binding is duck-typed here rather than
// imported from @cloudflare/workers-types: that keeps the `any`/`unknown` narrowing contained to this file.
import type { Mailer, MailMessage } from "../../app/src/welcome-email.js";

export interface SendEmailBinding {
  send(message: unknown): Promise<unknown>;
}

/** True when `v` looks like a usable send_email binding (an object with a `send` function). */
export function isSendEmailBinding(v: unknown): v is SendEmailBinding {
  return !!v && typeof v === "object" && typeof (v as { send?: unknown }).send === "function";
}

/** Builds a Mailer that forwards a MailMessage to the binding's send() in the shape it expects. */
export function mailerFromBinding(binding: SendEmailBinding): Mailer {
  return {
    async send(message: MailMessage): Promise<void> {
      await binding.send({
        from: { email: message.from.email, name: message.from.name },
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        attachments: message.attachments.map(a => ({
          content: a.content,
          filename: a.filename,
          type: a.type,
          disposition: a.disposition,
          ...(a.contentId ? { contentId: a.contentId } : {})
        }))
      });
    }
  };
}
