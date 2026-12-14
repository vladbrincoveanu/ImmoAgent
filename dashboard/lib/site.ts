import type { Metadata } from 'next';

export const site = 'https://immo-agent-vienna.vercel.app';
export const contact = 'contact@vladbrincoveanu.xyz';
export const capacity = 50;
export const monthlyEuro = 19;

export function pageInfo(path: string, title: string, description: string): Metadata {
  return {
    title, description, alternates: { canonical: path },
    openGraph: { type: 'website', title, description, url: path, images: ['/vienna.webp'] },
  };
}

export const publicPaths = ['/', '/de', '/dashboard', '/dashboard/map', '/coop', '/coop/private', '/alerts', '/mcp'];
