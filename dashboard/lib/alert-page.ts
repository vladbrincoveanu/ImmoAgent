import { privateHeaders } from './mcp/access';
import { brand } from './site';

/** The page behind a link in an alert email. Mail scanners open links, so only its button acts. */
export const alertPage = (status: number, title: string, body: string, button = '', lang = 'de-AT') => new Response(
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="robots" content="noindex"><title>${title} · ${brand}</title><style>
body{font:17px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 20px;color-scheme:light dark}
button{font:inherit;padding:12px 20px;cursor:pointer}</style></head><body><main><h1>${title}</h1><p>${body}</p>${
  button && `<form method="post"><button>${button}</button></form>`}</main></body></html>`,
  { status, headers: { ...privateHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer' } });
