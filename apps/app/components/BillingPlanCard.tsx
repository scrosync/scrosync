import { Badge, Button, Card, Row, Txt } from '@/components/ui';

export function PlanCard({ label, price, per, sub, note, featured, cta, busy, disabled, onPress }: {
  label: string; price: string; per?: string; sub?: string; note?: string; featured?: boolean;
  cta: string; busy?: boolean; disabled?: boolean; onPress: () => void;
}) {
  return (
    <Card tone={featured ? 'surface2' : 'surface'} className={featured ? 'border-[1.5px] border-accent' : 'border border-border'}>
      <Row className="items-center justify-between">
        <Txt variant="label" tone={featured ? 'link' : 'muted'}>{label}</Txt>
        {featured ? <Badge label="Best value" /> : null}
      </Row>
      <Row className="items-baseline gap-1">
        <Txt variant="title">{price}</Txt>
        {per ? <Txt tone="muted" weight={600}>{per}</Txt> : null}
      </Row>
      {sub ? <Txt tone="text" weight={600}>{sub}</Txt> : null}
      {note ? <Txt variant="sub" tone="muted">{note}</Txt> : null}
      <Button
        label={cta}
        kind={featured ? 'primary' : 'outline'}
        busy={busy}
        disabled={disabled}
        onPress={onPress}
        className="mt-2 self-stretch"
      />
    </Card>
  );
}
