const types = [['/dashboard', 'Apartments'], ['/vienna-houses', 'Houses']] as const;

export function HomeTypeSwitch({ current }: { current: (typeof types)[number][0] }) {
  return <nav aria-label="Home type" className="mb-5 inline-flex rounded-md border border-border p-1 text-sm">
    {types.map(([href, label]) => <a key={href} href={href} aria-current={href === current ? 'page' : undefined}
      className="inline-flex min-h-[44px] items-center rounded px-5 font-medium aria-[current=page]:bg-[var(--p-ink)] aria-[current=page]:text-[var(--p-bg)]">
      {label}
    </a>)}
  </nav>;
}
