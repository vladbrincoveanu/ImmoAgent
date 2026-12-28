import { landingMetadata, SharedLanding } from '../Landing';

export const metadata = landingMetadata(true);

export const revalidate = 60;

export default function Vienna() {
  return <SharedLanding german />;
}
