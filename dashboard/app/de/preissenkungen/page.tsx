import { PriceCuts, priceCutsMetadata, type PriceCutsProps } from '@/app/price-cuts/PriceCuts';

export const dynamic = 'force-dynamic';
export const metadata = priceCutsMetadata('de');

export default function Page(props: PriceCutsProps) {
  return <PriceCuts {...props} language="de" />;
}
