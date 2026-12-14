import { Demand } from './Demand';
import '../../mcp/mcp.css';

export const metadata = { title: 'Pro demand', robots: { index: false, follow: false } };

export default function ReportPage() {
  return <main className="wrap beta manage" id="top"><h1>Pro demand</h1><Demand /></main>;
}
