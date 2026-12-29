// Customer-facing printable invoice / estimate (HTML, Print or Save as PDF from the browser).
//   GET /api/print/document/<id>
// Built only from the cost-free document: no cost, vendor, markup or margin can appear here.
import { authenticate, errorResponse } from '../../lib/gateway.js';
import { renderPrintHtml } from '../../lib/costs.js';
import { renderChecklistPrint } from '../../lib/checklist-print.js';

export async function onRequest({ request, env, params }) {
  try {
    const actor = await authenticate(request, env);
    const parts = params.path || [];
    if (request.method === 'GET' && parts[0] === 'catalog-template.csv') {   // standard fallback template for supplier catalogs that cannot be read as they are
      if (actor.type === 'user' ? actor.role !== 'admin' : !actor.scopes?.includes('import')) return new Response('Office admins only', { status: 403 });
      const csv = 'supplier_part_number,item_code,description,cost,unit,category,vendor\r\nEXAMPLE-12345,,Example capacitor 45/5 MFD (delete this row),12.50,ea,Parts,Example Supply Co\r\n';
      return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="supplier-catalog-template.csv"', 'cache-control': 'no-store' } });
    }
    if (request.method === 'GET' && parts[0] === 'checklists' && +parts[1]) {
      const html = await renderChecklistPrint(env, actor, +parts[1]);
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });
    }
    if (request.method !== 'GET' || parts[0] !== 'document' || !+parts[1]) return new Response('Not found', { status: 404 });
    const html = await renderPrintHtml(env, actor, { id: +parts[1] });
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff' } });
  } catch (e) { return errorResponse(e); }
}
