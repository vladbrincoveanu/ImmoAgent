import { readRequestBody } from '@modelcontextprotocol/server';
import { error, privateHeaders } from '@/lib/mcp/access';
import { feedbackInput, submitFeedback } from '@/lib/mcp/feedback';
import { maxRequestBodySize, mcpAccess, retrySeconds } from '@/lib/mcp/request';

function limited(retryAt: number, message: string) {
  return Response.json({ error: message }, { status: 429,
    headers: { ...privateHeaders, 'Retry-After': String(retrySeconds(retryAt)) } });
}

export async function POST(req: Request) {
  try {
    const access = await mcpAccess(req, 'feedback');
    if (access instanceof Response) return access;
    if ('retryAt' in access) return limited(access.retryAt, 'Rate limit reached.');
    if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return error(415, 'Use application/json.');
    }
    let input: unknown;
    try {
      const body = await readRequestBody(req, maxRequestBodySize);
      if (body.tooLarge) return error(413, 'Feedback request too large.');
      input = JSON.parse(body.text);
    } catch {
      return error(400, 'Invalid JSON.');
    }
    const parsed = feedbackInput.safeParse(input);
    if (!parsed.success) return error(400, 'Provide a message of 1–1500 characters, an optional category (data, bug, feature or other) and an optional reply email.');
    const result = await submitFeedback(access.db, access.keyHash, parsed.data);
    if (result.status === 429) return limited(result.retryAt, result.error);
    if (result.status !== 200) return error(result.status, result.error);
    return Response.json(result.receipt, { headers: privateHeaders });
  } catch {
    return error(503, 'Feedback temporarily unavailable.');
  }
}
