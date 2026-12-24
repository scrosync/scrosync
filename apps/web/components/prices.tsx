import { PRICES } from '@/lib/site';

const ROWS = [
  { label: 'Every month', price: PRICES.monthly },
  { label: 'Every year', price: PRICES.annual },
  { label: 'Once, for life', price: PRICES.lifetime },
];

export function PriceList() {
  return (
    <dl className="border-t border-border">
      {ROWS.map(({ label, price }) => (
        <div key={label} className="flex items-baseline justify-between gap-6 border-b border-border py-5">
          <dt className="text-lg text-muted">{label}</dt>
          <dd className="text-right text-3xl font-extrabold tracking-tight tabular-nums">
            {price.usd} <span className="ml-2 text-base font-medium tracking-normal text-muted">{price.inr}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
