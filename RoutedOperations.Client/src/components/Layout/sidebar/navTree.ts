import type { ReactNode } from 'react';

// The sidebar's menu model and the pure helpers it (and a TopBar breadcrumb)
// derive state from. Ported from dfrntdrive_configurator's navSections.tsx.

export interface NavItem {
  /**
   * For a LEAF this is the route. For a GROUP (an item with `children`) it is a
   * synthetic non-route key, e.g. `grp:compliance` - groups are not navigable,
   * clicking one expands it. `isGroup()` is the single place that tells them apart.
   */
  id: string;
  label: string;
  /** Greyed out and not clickable. */
  disabled?: boolean;
  /** Alert count badge (yellow) on this row. */
  badge?: number;
  /** Third tier: a group of leaves inside a section. */
  children?: NavItem[];
}

export interface NavSection {
  id: string;
  label: string;
  /** Section glyph, ~20px. Tabler for logistics, Lucide for chrome. */
  icon: ReactNode;
  /** One leaf = a direct link (the header navigates, no chevron). */
  items: NavItem[];
  /** Alert count badge (yellow) on the section header. */
  badge?: number;
  /** Red dot on a direct-link section - only for a real alert, never as decoration. */
  alertDot?: boolean;
}

export const isGroup = (item: NavItem): boolean => Array.isArray(item.children);

/** Every navigable leaf under `items`, in order. Groups contribute their children. */
export const flattenItems = (items: NavItem[]): NavItem[] =>
  items.flatMap((item) => (isGroup(item) ? flattenItems(item.children!) : [item]));

/**
 * The ONE active leaf in the whole tree: the longest route that is the pathname
 * or a prefix of it. Global rather than per section, so a parent route
 * (`/settings`) and a child (`/settings/roles`) can never both light up, even
 * when they sit in different sections. Group ids never match - they don't start with '/'.
 */
export const activeLeafId = (sections: NavSection[], pathname: string): string | null =>
  sections
    .flatMap((s) => flattenItems(s.items))
    .filter((i) => pathname === i.id || pathname.startsWith(i.id + '/'))
    .reduce<string | null>((best, i) => (best === null || i.id.length > best.length ? i.id : best), null);

/**
 * Which section - and which group inside it - own `leafId`. Resolved from the
 * winning leaf rather than re-prefix-matching per section, so `/fleet-management`
 * never opens the section holding `/fleet`.
 */
export function locateLeaf(
  sections: NavSection[],
  leafId: string | null,
): { sectionId: string | null; groupIds: string[] } {
  if (leafId === null) return { sectionId: null, groupIds: [] };
  for (const section of sections) {
    for (const item of section.items) {
      if (!isGroup(item)) {
        if (item.id === leafId) return { sectionId: section.id, groupIds: [] };
        continue;
      }
      if (flattenItems(item.children!).some((c) => c.id === leafId)) {
        return { sectionId: section.id, groupIds: [item.id] };
      }
    }
  }
  return { sectionId: null, groupIds: [] };
}

/**
 * Human-readable trail to `leafId`, for the sidebar's "All sections" row and a
 * TopBar breadcrumb. Null when the route owns no nav leaf - render no trail
 * rather than a guess.
 */
export function navTrail(
  sections: NavSection[],
  leafId: string | null,
): { sectionLabel: string; groupLabels: string[]; leafLabel: string } | null {
  const { sectionId, groupIds } = locateLeaf(sections, leafId);
  if (sectionId === null) return null;

  const section = sections.find((s) => s.id === sectionId);
  const leaf = section && flattenItems(section.items).find((i) => i.id === leafId);
  if (!section || !leaf) return null;

  return {
    sectionLabel: section.label,
    groupLabels: groupIds
      .map((id) => section.items.find((i) => i.id === id)?.label)
      .filter((label): label is string => !!label),
    leafLabel: leaf.label,
  };
}

/**
 * Every expandable section (not a direct link) and every group, so the sidebar
 * can start fully open. Direct-link sections have no chevron and are excluded.
 */
export const allExpandableIds = (sections: NavSection[]): { sections: string[]; groups: string[] } => ({
  sections: sections
    .filter((s) => !(s.items.length === 1 && s.items.every((i) => !isGroup(i))))
    .map((s) => s.id),
  groups: sections.flatMap((s) => s.items.filter(isGroup).map((i) => i.id)),
});
