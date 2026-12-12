import { Demand } from './Demand';
import '../../mcp/mcp.css';

export const metadata = { title: 'MCP demand', robots: { index: false, follow: false } };

export default function ReportPage() {
  return <main className="wrap beta manage" id="top"><h1>MCP demand</h1><Demand /></main>;
}
