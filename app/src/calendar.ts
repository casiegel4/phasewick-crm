// Calendar events from pursuit due / Q&A cutoff dates and follow-up dues. Pure helper; the browser builds the same list from bootstrap data.
import { OPEN_STAGES, RESPONDED_STAGES, localToday } from "./pipeline.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export type CalendarKind = "proposal_due" | "qa_cutoff" | "followup";

export interface CalendarEvent {
  id: string;
  kind: CalendarKind;
  date: string;
  title: string;
  overdue: boolean;
  href: string;
  meta?: string;
  recordId: string;
}

const openNotResponded = (stage: string) => OPEN_STAGES.includes(stage) && !RESPONDED_STAGES.includes(stage);
const isOpen = (stage: string) => OPEN_STAGES.includes(stage);
/** Same rule as features.isOverdue: not done and due before today. */
const fuOverdue = (f: { done: boolean; due: string }, today: string) => !f.done && ISO.test(f.due) && f.due < today;

/** Build sorted calendar events for month/week views. */
export function buildCalendarEvents(
  pursuits: Array<{ id: string; title?: string; due?: string; qaCutoff?: string; stage?: string }>,
  followups: Array<{ id: string; text?: string; due?: string; done?: boolean; pursuit?: string; partner?: string; contact?: string }>,
  today = localToday()
): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const p of pursuits) {
    const stage = String(p.stage || "");
    if (ISO.test(p.due || "")) {
      out.push({
        id: `due:${p.id}`, kind: "proposal_due", date: p.due!, title: String(p.title || "Pursuit"),
        overdue: openNotResponded(stage) && p.due! < today, href: `#/pursuit/${encodeURIComponent(p.id)}`,
        meta: "Proposal due", recordId: p.id
      });
    }
    if (ISO.test(p.qaCutoff || "")) {
      out.push({
        id: `qa:${p.id}`, kind: "qa_cutoff", date: p.qaCutoff!, title: String(p.title || "Pursuit"),
        overdue: isOpen(stage) && p.qaCutoff! < today, href: `#/pursuit/${encodeURIComponent(p.id)}`,
        meta: "Q&A cutoff", recordId: p.id
      });
    }
  }
  for (const f of followups) {
    if (!ISO.test(f.due || "")) continue;
    let href = "#/followups";
    if (f.pursuit) href = `#/pursuit/${encodeURIComponent(f.pursuit)}`;
    else if (f.partner) href = `#/partner/${encodeURIComponent(f.partner)}`;
    else if (f.contact) href = `#/contact/${encodeURIComponent(f.contact)}`;
    out.push({
      id: `fu:${f.id}`, kind: "followup", date: f.due!, title: String(f.text || "Follow-up"),
      overdue: fuOverdue({ done: !!f.done, due: f.due! }, today), href,
      meta: "Follow-up", recordId: f.id
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}
