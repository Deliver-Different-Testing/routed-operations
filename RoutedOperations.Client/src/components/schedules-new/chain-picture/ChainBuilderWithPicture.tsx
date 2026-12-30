import { useMemo, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { Box, Button, Group } from '@mantine/core';
import { ChainBuilder } from '../ChainBuilder';
import type { Leg } from '../ChainBuilder';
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

interface RoutePictureArgs {
  legs: Leg[];
  lookups: ChainBuilderProps['lookups'];
  scheduleName?: string;
  clientName?: string;
  /** Called before a leg picked in the picture is opened, e.g. to show the tab holding the legs. */
  onPickLeg?: () => void;
}

export interface RoutePicture {
  /** The "Hide/Show route picture" switch (per user). */
  toggle: ReactNode;
  /** The picture, or null while the user has it turned off. */
  picture: ReactNode;
  /** Props to spread on the ChainBuilder so the picture and the cards share the open leg. */
  builderProps: Pick<ChainBuilderProps, 'expanded' | 'onExpandedChange' | 'legIcon'>;
  /** Put on the element holding the ChainBuilder, so a picked leg scrolls into view. */
  legsRef: RefObject<HTMLDivElement | null>;
}

/** The route picture as separate pieces, so a caller can draw it away from the leg cards. */
export function useRoutePicture({ legs, lookups, scheduleName, clientName, onPickLeg }: RoutePictureArgs): RoutePicture {
  const [enabled, setEnabled] = useChainPictureSetting();
  const [expanded, setExpanded] = useState<number | null>(0);
  const legsRef = useRef<HTMLDivElement | null>(null);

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

  const openLeg = (legId: string | null) => {
    const index = legIndexOf(legId);
    onPickLeg?.();
    setExpanded(index);
    if (index === null) return;
    // Two frames: the caller may first have to render the tab holding the cards.
    requestAnimationFrame(() => requestAnimationFrame(() =>
      legsRef.current
        ?.querySelector(`[data-leg-card="${index}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
    ));
  };

  if (!model) return { toggle, picture: null, builderProps: {}, legsRef };

  return {
    toggle,
    picture: (
      <Box mb="sm">
        <JobsOnly
          model={model}
          selectedLegId={expanded === null ? null : `leg-${expanded}`}
          onSelectLeg={openLeg}
        />
      </Box>
    ),
    builderProps: {
      expanded,
      onExpandedChange: setExpanded,
      legIcon: (_leg, index) => {
        const pictureLeg = model.legs.find((l) => l.id === `leg-${index}`);
        return pictureLeg ? <LegGlyph leg={pictureLeg} filled={false} size={22} /> : null;
      },
    },
    legsRef,
  };
}

/** The schedule editor's ChainBuilder with the route picture above it when the user has turned it on. */
export function ChainBuilderWithPicture({ scheduleName, clientName, ...builderProps }: Props) {
  const { toggle, picture, builderProps: pictureProps, legsRef } = useRoutePicture({
    legs: builderProps.legs, lookups: builderProps.lookups, scheduleName, clientName,
  });
  return (
    <div ref={legsRef}>
      {toggle}
      {picture}
      <ChainBuilder {...builderProps} {...pictureProps} />
    </div>
  );
}
