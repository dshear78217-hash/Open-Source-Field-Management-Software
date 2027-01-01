// v40.29.0: one overdue rule for every screen and API.
// An invoice is overdue when it is not void and not a draft (status final, sent or partial),
// its balance is more than $0, it has a due date, and that due date is before today in Arizona.
// A missing due date is never overdue.
export const OVERDUE_STATUSES = ['final', 'sent', 'partial'];
export function isOverdue(d, today, balance) {
  if (!d || d.kind !== 'invoice') return false;
  const bal = balance ?? d.balance ?? d.totals?.balance;
  const due = d.due_date ? String(d.due_date).slice(0, 10) : '';
  return OVERDUE_STATUSES.includes(d.status) && Number(bal) > 0 && !!due && due < today;
}
export function daysOverdue(d, today) {
  return Math.round((Date.parse(today) - Date.parse(String(d.due_date).slice(0, 10))) / 864e5);
}
/** Days past the due date as of a calendar day. Zero when the invoice is not yet due or has no due date. */
export function daysPastDue(dueDate, asOf) {
  if (!dueDate || !asOf) return 0;
  const days = Math.round((Date.parse(String(asOf).slice(0, 10)) - Date.parse(String(dueDate).slice(0, 10))) / 864e5);
  return days > 0 ? days : 0;
}
/** A/R bucket from days past the due date. Current includes not-yet-due and invoices with no due date. */
export function agingBucket(daysPast) {
  const n = +daysPast || 0;
  if (n <= 0) return 'current';
  if (n <= 30) return 'd1_30';
  if (n <= 60) return 'd31_60';
  if (n <= 90) return 'd61_90';
  return 'd90_plus';
}
