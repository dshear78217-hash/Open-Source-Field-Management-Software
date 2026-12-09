// Public: GET /invoice/{token}/pdf (no session). Same token rules as the HTML page. Cost-free PDF.
import { getPublicInvoice, notFoundPage, publicInvoicePdf } from '../../lib/invoice-email.js';
import { pdfResponse } from '../../lib/invoice-pdf.js';

export async function onRequestGet({ params, env }) {
  try {
    const inv = await getPublicInvoice(env, String(params.token || ''));
    const { bytes, filename } = publicInvoicePdf(inv);
    return pdfResponse(bytes, filename);
  } catch (e) {
    if (e?.status && e.status !== 404) console.error('invoice pdf', e.message?.slice(0, 160));
    return notFoundPage();
  }
}
