// The token arrives after "#". Keep it for this tab and take it out of the address bar.
const fromHash = new URLSearchParams(location.hash.slice(1)).get('token');
if (fromHash) {
  sessionStorage.setItem('token', fromHash);
  history.replaceState(null, '', location.pathname);
}
// On the public website a cookie gives each visitor their own network, and its token.
const visitor = document.cookie.match(/__Host-demo=([\w-]{32})/)?.[1];
export const token = sessionStorage.getItem('token') ?? visitor;
export const isPublicDemo = token !== undefined && token === visitor;
// Pasting the operator link into an open tab. Ordinary "#section" links must not reload the page.
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#token=')) location.reload(); });
