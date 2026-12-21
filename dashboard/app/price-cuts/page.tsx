import { PriceCuts, priceCutsMetadata, type PriceCutsProps } from './PriceCuts';

export const dynamic = 'force-dynamic';
export const metadata = priceCutsMetadata('en');

export default function Page(props: PriceCutsProps) {
  return <PriceCuts {...props} language="en" />;
}
