import { Landing, landingMetadata, type LandingProps } from '../Landing';

// The home page for one visitor. See the rewrites in next.config.js.
export const metadata = landingMetadata(false);

export default function Page(props: LandingProps) {
  return <Landing {...props} />;
}
