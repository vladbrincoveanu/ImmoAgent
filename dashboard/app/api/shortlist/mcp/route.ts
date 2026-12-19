import type { NextRequest } from 'next/server';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getDb } from '@/lib/mongodb';
import { accountOrigin } from '@/lib/user';
import { error, hash, sameOrigin } from '@/lib/mcp/access';
import { limited } from '@/lib/mcp/demand';
import { maxRequestBodySize } from '@/lib/mcp/request';
import { enabled, isId, previewPath } from '@/lib/shortlist/config';
import { makePreview, readShared } from '@/lib/shortlist/orders';
import { comparison, PRICE, querySchema } from '@/lib/shortlist/search';

export const dynamic = 'force-dynamic';
const failure = (text: string) => ({isError:true,content:[{type:'text' as const,text}]});
const reply = (data: Record<string,unknown>) => ({
  structuredContent:data, content:[{type:'text' as const,text:JSON.stringify(data)}],
});

// No Pro key, account cookies, checkout or write tools. Bind optional reads to a
// separate random header held by the connector. A preview URL alone never grants access.
export async function POST(req: NextRequest) {
  if (!enabled()) return error(404,'Unavailable');
  if (!sameOrigin(req)) return error(403,'Invalid origin');
  const db = getDb();
  if (!db) return error(503,'Unavailable');
  const token = req.headers.get('x-shortlist-connection');
  const connection = isId(token) ? hash(token) : undefined;
  const server = new McpServer({name:'immo-wien-shortlists',version:'1.0.0'});
  server.registerTool('preview_shortlist',{
    description:'Free Vienna co-op search. Choose contribution or total_move_in explicitly. Show all free_listings with rent, upfront costs and direct provider links, the budget warning and exact preview URL. No login needed. An optional offer covers additional homes only. The user alone can save, buy or share in their browser. Never infer availability.',
    inputSchema:querySchema,
    annotations:{destructiveHint:false,openWorldHint:true},
  },async query => {
    try {
      if (await limited(db,req,'shortlist',40)) return failure('Preview limit reached. Try later.');
      const p = await makePreview(db,query,connection);
      return reply({...p.info,checked:p.checked.toISOString(),preview_id:p._id,
        preview_url:accountOrigin(req)+previewPath(p._id),expires:p.expires.toISOString(),
        free_listings:p.free.map(h=>({
          provider:h.provider,district:h.district,rooms:h.rooms,area_m2:h.area,monthly_rent_eur:h.rent/100,
          contribution_eur:h.contribution/100,deposit_eur:h.deposit == null ? null : h.deposit/100,
          improvements_eur:h.extra == null ? null : h.extra/100,utilities:h.utilities,
          advertised_start:h.availableFrom,provider_url:h.link,
        })),
        offer:p.keys.length ? {homes:p.free.length+p.keys.length,additional_homes:p.keys.length,
          one_time_eur:PRICE/100,mode:'Stripe test only',included_with_pro:true} : null,
        sharing_available:!!connection && p.keys.length > 0});
    } catch { return failure('Search unavailable. No payment was started.'); }
  });
  server.registerTool('read_shared_shortlist',{
    description:'Read one comparison after the user explicitly shares in their browser. Reuse the original preview_id. If denied, do not retry without permission.',
    inputSchema:z.strictObject({preview_id:z.string().regex(/^[\w-]{43}$/)}),
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},
  },async ({preview_id}) => {
    try {
      const result = connection && await readShared(db,preview_id,connection);
      if (!result) return failure('Access denied. This shortlist is not shared with this connection.');
      return reply({homes:result.homes.length,comparison:comparison(result.checked,result.homes)});
    } catch { return failure('Shortlist temporarily unavailable.'); }
  });
  try {
    const response = await createMcpHandler(()=>server,{maxRequestBodySize}).fetch(req);
    response.headers.set('Cache-Control','private, no-store');
    return response;
  } catch { return error(503,'Preview unavailable'); }
}
