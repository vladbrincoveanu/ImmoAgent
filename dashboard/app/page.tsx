import { Landing, landingMetadata, type LandingProps } from './Landing';

export const metadata = landingMetadata(false);

export default function Home(props: LandingProps) {
  return <Landing {...props} />;
}
