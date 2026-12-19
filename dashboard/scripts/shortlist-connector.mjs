// Local MCP stdio bridge for clients without per-process HTTP headers.
// Forward only to the loopback shortlist endpoint, with one credential per launch.
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';

const credential = randomBytes(32).toString('base64url');
const origin = process.argv.includes('--google') ? 'http://localhost:3110' : 'http://127.0.0.1:3109';
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
const input = createInterface({input:process.stdin});
for await (const line of input) {
  let message;
  try {
    message = JSON.parse(line);
    const response = await fetch(origin+'/api/shortlist/mcp',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
      headers:{'x-shortlist-connection':credential,'content-type':'application/json',accept:'application/json, text/event-stream'},
      body:line,
    });
    if (message.id === undefined) continue;
    if (!response.ok) throw Error();
    const text = await response.text();
    // Stateless MCP requests may return a JSON body or a finite event stream.
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      for (const event of text.split(/\r?\n\r?\n/)) {
        const data = event.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5)).join('\n');
        if (data) send(JSON.parse(data));
      }
    } else send(JSON.parse(text));
  } catch {
    if (message?.id !== undefined) send({jsonrpc:'2.0',id:message.id,error:{code:-32603,message:'Local shortlist unavailable.'}});
  }
}
