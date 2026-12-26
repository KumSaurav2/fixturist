export interface Stat {
  label: string;
  count: number;
}

export function StatsPanel({ heading, stats }: { heading: string; stats: Stat[] }) {
  return (
    <section style={{ marginTop: 12 }}>
      <h4 style={{ margin: '0 0 6px' }}>{heading}</h4>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {stats.map((s) => <li key={s.label}>{s.label}: {s.count}</li>)}
      </ul>
    </section>
  );
}
