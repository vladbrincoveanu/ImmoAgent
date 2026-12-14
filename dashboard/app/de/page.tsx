import { Landing, landingMetadata, type LandingProps } from '../Landing';

export const metadata = landingMetadata(true);

export default function Vienna(props: LandingProps) {
  return <Landing {...props} german />;
}
