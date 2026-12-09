import { handleLogout } from '../lib/session-login.js';
export async function onRequestPost({ request }) {
  return handleLogout(new URL(request.url));
}
