import Link from 'next/link';

export default function MissingListing() {
  return <main className="wrap py-16">
    <h1>Ad taken down or no longer available</h1>
    <p>We can no longer verify this ad.</p>
    <Link className="underline" href="/dashboard">Browse current homes</Link>
  </main>;
}
