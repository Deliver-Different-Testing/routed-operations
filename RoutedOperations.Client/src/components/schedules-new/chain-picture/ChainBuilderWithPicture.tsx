import { useMemo, useRef, useState, type ComponentProps } from 'react';
import { Box, Button, Group } from '@mantine/core';
import { ChainBuilder } from '../ChainBuilder';
import { chainFromSchedule } from './chain/buildChain';
import { JobsOnly } from './JobsOnly';
import { LegGlyph } from './kit';
import { toScheduleLookups } from './scheduleLookups';
import { useChainPictureSetting } from './useChainPictureSetting';

type ChainBuilderProps = ComponentProps<typeof ChainBuilder>;

type Props = Omit<ChainBuilderProps, 'expanded' | 'onExpandedChange' | 'legIcon'> & {
  scheduleName?: string;
  clientName?: string;
};

const legIndexOf = (legId: string | null): number | null => {
  const digits = legId?.startsWith('leg-') ? legId.slice(4) : '';
  const index = digits === '' ? NaN : Number(digits);
  return Number.isInteger(index) ? index : null;
};

/** The schedule editor's ChainBuilder with the route picture above it when the user has turned it on. */
export function ChainBuilderWithPicture({ scheduleName, clientName, ...builderProps }: Props) {
  const [enabled, setEnabled] = useChainPictureSetting();
  const [expanded, setExpanded] = useState<number | null>(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const { legs, lookups } = builderProps;

  const model = useMemo(
    () => (enabled ? chainFromSchedule(legs, toScheduleLookups(lookups, { scheduleName, clientName })) : null),
    [enabled, legs, lookups, scheduleName, clientName],
  );

  const toggle = (
    <Group justify="flex-end" mb={4}>
      <Button variant="subtle" size="compact-xs" onClick={() => { setExpanded(0); setEnabled(!enabled); }}>
        {enabled ? 'Hide route picture' : 'Show route picture'}
      </Button>
    </Group>
  );

  if (!model) {
    return (
      <>
        {toggle}
        <ChainBuilder {...builderProps} />
      </>
    );
  }

  const openLeg = (legId: string | null) => {
    const index = legIndexOf(legId);
    setExpanded(index);
    if (index === null) return;
    requestAnimationFrame(() =>
      rootRef.current
        ?.querySelector(`[data-leg-card="${index}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
    );
  };

  return (
    <div ref={rootRef}>
      {toggle}
      <Box mb="sm">
        <JobsOnly
          model={model}
          selectedLegId={expanded === null ? null : `leg-${expanded}`}
          onSelectLeg={openLeg}
        />
      </Box>
      <ChainBuilder
        {...builderProps}
        expanded={expanded}
        onExpandedChange={setExpanded}
        legIcon={(_leg, index) => {
          const pictureLeg = model.legs.find((l) => l.id === `leg-${index}`);
          return pictureLeg ? <LegGlyph leg={pictureLeg} filled={false} size={22} /> : null;
        }}
      />
    </div>
  );
}
