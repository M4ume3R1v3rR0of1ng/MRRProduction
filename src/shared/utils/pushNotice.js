// src/shared/utils/pushNotice.js
//
// Phone push for the automations in Settings → Automations, alongside their emails.
//
// sendPushNotice() asks /.netlify/functions/send-push to buzz the iPhones of the
// given company members (by email, the same addresses the automation already
// resolved for its email). It works from the website too: the sender does not need
// the app, only the people receiving it do.
//
// deliverAutomation() is the one place an automation turns "who and what" into
// sends: email if that channel is on, push if that one is, each failure reported
// rather than thrown, because no job, ticket or chat message may fail on account of
// a notification.
import { getAccessToken } from "./supabase";
import { sendEmail } from "./email";

// send-email.js and send-push.js both refuse more than 10 recipients a request.
export const MAX_RECIPIENTS_PER_SEND = 10;

export async function sendPushNotice({ to, title, body, route }) {
  try {
    const accessToken = await getAccessToken();
    const response = await fetch("/.netlify/functions/send-push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to, title, body, route, accessToken }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Push failed (${response.status})`);
    return { success: true, ...result };
  } catch (err) {
    console.error("pushNotice: push not sent:", err.message);
    return { success: false, error: err.message };
  }
}

/**
 * A push is a line on a lock screen, not an email: the subject is the title, and the
 * body is the email's own text with the heading and markup taken out, cut to fit.
 */
export function pushFromMail(mail, maxBody = 178) {
  const text = String(mail?.html || "")
    .replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|blockquote|li)>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  const body = text.length > maxBody ? `${text.slice(0, maxBody - 1).trimEnd()}…` : text;
  return { title: String(mail?.subject || "Steadwerk"), body };
}

// A single address passed as a string goes out as a string, exactly as the email
// helpers sent it before push existed; a list is split at the 10-recipient cap.
function batches(to) {
  if (!Array.isArray(to)) return to ? [to] : [];
  const list = to;
  const out = [];
  for (let i = 0; i < list.length; i += MAX_RECIPIENTS_PER_SEND) {
    out.push(list.slice(i, i + MAX_RECIPIENTS_PER_SEND));
  }
  return out;
}

/**
 * Send one automation over the channels that are on.
 *
 * @param {object} a
 * @param {string[]} a.to           recipient emails, already resolved and deduplicated
 * @param {{email:boolean,push:boolean}} a.channels
 * @param {{subject:string,html:string}} [a.mail]      what the email says
 * @param {{subject:string,html:string}} [a.pushMail]  what the push says, if it differs
 *        (a maintenance ticket can be "urgent" on one channel and "filed" on the other)
 * @param {string} [a.route]        app page a tap on the push opens, e.g. "/requests"
 * @returns {Promise<{sent:boolean, emailed:boolean, pushed:boolean, error?:string}>}
 */
export async function deliverAutomation({
  to,
  channels,
  mail,
  pushMail,
  route,
  send = sendEmail,
  push = sendPushNotice,
}) {
  let emailed = false;
  let pushed = false;
  const errors = [];

  if (channels?.email && mail) {
    try {
      await Promise.all(
        batches(to).map((batch) => send({ to: batch, subject: mail.subject, html: mail.html })),
      );
      emailed = true;
    } catch (err) {
      errors.push(err?.message || String(err));
    }
  }

  const forPush = pushMail || mail;
  if (channels?.push && forPush) {
    const { title, body } = pushFromMail(forPush);
    try {
      const results = await Promise.all(
        batches(to).map((batch) => push({ to: batch, title, body, route })),
      );
      const failed = results.find((r) => r && r.success === false);
      if (failed) errors.push(failed.error || "push failed");
      else pushed = true;
    } catch (err) {
      errors.push(err?.message || String(err));
    }
  }

  const result = { sent: emailed || pushed, emailed, pushed };
  if (errors.length) result.error = errors.join("; ");
  return result;
}
