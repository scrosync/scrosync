const POSTERS = [
  ['#7a3f4b', '#2a1118'],
  ['#34506f', '#101a2c'],
  ['#2f6b5e', '#0e2722'],
  ['#6b4f8a', '#1f1430'],
  ['#8a5a2f', '#2c1808'],
  ['#3f5f8c', '#101b2c'],
  ['#7d6a3a', '#28200d'],
  ['#5d3f6e', '#1a1024'],
];

export function Poster({
  seed,
  title,
  className = '',
  children,
}: {
  seed: number;
  title?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const [from, to] = POSTERS[seed % POSTERS.length];
  return (
    <div
      className={`relative overflow-hidden rounded-2xl ${className}`}
      style={{ background: `linear-gradient(135deg, ${from}, ${to})` }}
    >
      <span
        aria-hidden
        className="absolute size-[70%] rounded-full opacity-30 blur-2xl"
        style={{
          background: '#ffffff',
          top: `${10 + ((seed * 13) % 30)}%`,
          left: `${8 + ((seed * 7) % 35)}%`,
        }}
      />
      <span aria-hidden className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/70 to-transparent" />
      {title ? (
        <span className="absolute inset-x-2 bottom-2 text-sm font-bold leading-tight text-white">{title}</span>
      ) : null}
      {children}
    </div>
  );
}
