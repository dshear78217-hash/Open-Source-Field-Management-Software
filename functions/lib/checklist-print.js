import { listJobChecklists } from './checklists.js';
import { one } from './core.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function renderChecklistPrint(env, actor, jobId) {
  const data = await listJobChecklists(env, actor, { job_id: jobId });
  const job = await one(env, 'SELECT job_number FROM jobs WHERE id=?', jobId);
  const sections = data.items.map(c => {
    const items = c.items.map(i => {
      let answer;
      if (i.skipped) answer = 'Skipped';
      else if (!i.answered && !i.value_text) answer = 'Not answered';
      else if (i.type === 'number') answer = String(i.value_number ?? '') + (i.unit ? ' ' + i.unit : '');
      else if (i.type === 'pass_fail') answer = i.result === 'na' ? 'N/A' : i.result === 'pass' ? 'Pass' : i.result === 'fail' ? 'Fail' : '';
      else if (i.type === 'checkbox') answer = [i.checked ? 'Done' : 'Not done', i.value_text].filter(Boolean).join(' · ');
      else answer = i.value_text || '';
      return '<tr><td>' + esc(i.label) + '</td><td>' + esc(answer) + (i.note ? '<div>' + esc(i.note) + '</div>' : '') + '</td></tr>';
    }).join('');
    return '<section data-checklist-id="' + esc(c.id) + '"><h2>' + esc(c.display_name || c.name) + '</h2><p>' +
      esc(c.status === 'complete' ? 'Complete' : 'Open') + ' · ' + esc(c.done) + '/' + esc(c.total) +
      (c.skipped ? ' · ' + esc(c.skipped) + ' skipped' : '') +
      (c.completed_by ? ' · Completed by ' + esc(c.completed_by) : '') + '</p>' +
      (items ? '<table><thead><tr><th>Item</th><th>Answer</th></tr></thead><tbody>' + items + '</tbody></table>' : '<p>No items.</p>') +
      (c.comment ? '<p>Comments: ' + esc(c.comment) + '</p>' : '') + '</section>';
  }).join('');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Checklists ' +
    esc(job?.job_number || jobId) + '</title><style>body{font-family:Arial,sans-serif;max-width:850px;margin:24px auto;padding:0 16px;color:#111}section{margin:24px 0}h2{font-size:20px;border-bottom:1px solid #999;padding-bottom:4px;break-after:avoid}table{width:100%;border-collapse:collapse}th,td{text-align:left;vertical-align:top;border-bottom:1px solid #ddd;padding:6px}tr{break-inside:avoid}table{table-layout:fixed}th:first-child{width:68%}p{white-space:pre-wrap}@media print{body{margin:0;padding:0}.noprint{display:none}}</style></head><body><p class="noprint">Use your browser’s Print command to print this report or save it as a PDF.</p><h1>Checklists — ' +
    esc(job?.job_number || jobId) + '</h1>' + (sections || '<p>No checklists attached.</p>') + '</body></html>';
}
