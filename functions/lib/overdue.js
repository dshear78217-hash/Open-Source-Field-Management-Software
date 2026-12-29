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
