import { landingMetadata, SharedLanding } from './Landing';

export const metadata = landingMetadata(false);

export const revalidate = 60;

export default function Home() {
  return <SharedLanding />;
}
