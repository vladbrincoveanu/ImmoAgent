// Set at build time by deploy/vps/web/build.sh. Vercel builds leave it unset.
export const onVps = process.env.NEXT_PUBLIC_HOST === 'vps';
