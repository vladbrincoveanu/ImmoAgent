import { Directory, directoryMetadata, type DirectoryProps } from '@/app/_rentals/Directory';

export const dynamic = 'force-dynamic';

export function generateMetadata(props: DirectoryProps) {
  return directoryMetadata(props, 'de');
}

export default function Page(props: DirectoryProps) {
  return <Directory {...props} language="de" />;
}
