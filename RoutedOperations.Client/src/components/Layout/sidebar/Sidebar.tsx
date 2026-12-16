import { useMemo, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import {
  Avatar, Badge, Box, Group, Image, NavLink, Stack, Text, Tooltip, UnstyledButton, useMantineTheme,
} from '@mantine/core';
import { Link, useLocation } from 'react-router';
import { ChevronDown, ChevronLeft } from 'lucide-react';
import { Icon } from '../../common/icon/Icon';
import { activeLeafId, allExpandableIds, flattenItems, isGroup, locateLeaf, navTrail, type NavItem, type NavSection } from './navTree';
import { type sideMenuColors } from '../../../styles/mantineTheme';
import classes from './Sidebar.module.css';

// The DFRNT side menu, as built in dfrntdrive_configurator: a solid shell panel
// (never glass), a logo + app-name header, an "All sections" trail while a
// section is open, sections → optional groups → leaves, one active row marked
// by an inset accent bar, a 72px icon rail with tooltips, an action strip and an
// identity card at the foot.

export const NAV_WIDTH = 264;
export const RAIL_WIDTH = 72;

type ShellColors = typeof sideMenuColors;

export interface SidebarUser {
  name: string;
  email?: string;
  /** Extra line under the email, e.g. the tenant's timezone. `detailTitle` is its hover text. */
  detail?: string;
  detailTitle?: string;
  /** Defaults to the first letters of the first two words of `name`. */
  initials?: string;
  /** Avatar colour - a theme colour name. Defaults to the shell accent. */
  color?: string;
}

interface Props {
  sections: NavSection[];
  /** Rail mode: icon-only section rows with tooltips, no labels or children. */
  collapsed: boolean;
  /** Rail only: leave rail mode so the section the user picked can show its children. */
  onExpand?: () => void;
  /** Called after any navigation (close the mobile drawer here). */
  onNavigate?: () => void;
  /** App name and lane, e.g. "Settings" / "Tenant administration". */
  title: string;
  subtitle?: string;
  /** Logo mark, rendered 32px in a 40px box. */
  logoSrc?: string;
  /** Identity card at the foot (hidden in the rail). */
  user?: SidebarUser;
  /** Action strip above the identity card, e.g. a light accent Button. Gets `collapsed`. */
  actions?: (collapsed: boolean) => ReactNode;
  /**
   * Shell colours. Defaults to the theme's `other.sideMenu`: the tenant's Branding secondary panel and
   * primary active bar, or the DFRNT Ink panel + Cyan active bar when the tenant has no Branding.
   */
  shell?: ShellColors;
}

export default function Sidebar({
  sections, collapsed, onExpand, onNavigate, title, subtitle, logoSrc, user, actions, shell: shellProp,
}: Props) {
  const theme = useMantineTheme();
  const shell: ShellColors = shellProp ?? theme.other.sideMenu;
  const location = useLocation();

  const activeId = useMemo(() => activeLeafId(sections, location.pathname), [sections, location.pathname]);
  const activeLocation = useMemo(() => locateLeaf(sections, activeId), [sections, activeId]);
  const trail = useMemo(() => navTrail(sections, activeId), [sections, activeId]);

  /*
   * Expand state belongs to the user: a section or group the user opens stays
   * open until they close it (its own header, or "All sections"). Navigating
   * only ADDS the destination's section and group so the current page is
   * visible; it never closes anything. The union runs during render when the
   * pathname changes rather than in an effect, so there is no extra frame and
   * no effect loop. Sections and groups are both multi-open; `openSections` is
   * kept in opening order, so its last entry is the most recently opened.
   */
  const withActive = (sectionIds: string[], groupIds: string[]) => ({
    sections: activeLocation.sectionId && !sectionIds.includes(activeLocation.sectionId)
      ? [...sectionIds, activeLocation.sectionId]
      : sectionIds,
    groups: [...groupIds, ...activeLocation.groupIds.filter((id) => !groupIds.includes(id))],
  });

  const [open, setOpen] = useState(() => {
    const all = allExpandableIds(sections);
    return withActive(all.sections, all.groups);
  });
  const [seenPath, setSeenPath] = useState(location.pathname);
  if (seenPath !== location.pathname) {
    setSeenPath(location.pathname);
    setOpen(withActive(open.sections, open.groups));
  }
  // Sections and groups start open. Ones that first appear after mount (a tree that loads late) open once too.
  const [knownIds, setKnownIds] = useState(() => {
    const all = allExpandableIds(sections);
    return [...all.sections, ...all.groups];
  });
  const allIds = allExpandableIds(sections);
  const fresh = {
    sections: allIds.sections.filter((id) => !knownIds.includes(id)),
    groups: allIds.groups.filter((id) => !knownIds.includes(id)),
  };
  if (fresh.sections.length > 0 || fresh.groups.length > 0) {
    setKnownIds([...knownIds, ...fresh.sections, ...fresh.groups]);
    setOpen((prev) => ({
      sections: [...prev.sections, ...fresh.sections.filter((id) => !prev.sections.includes(id))],
      groups: [...prev.groups, ...fresh.groups.filter((id) => !prev.groups.includes(id))],
    }));
  }
  const { sections: openSections, groups: openGroups } = open;

  const isSectionActive = (section: NavSection) =>
    activeId !== null && flattenItems(section.items).some((item) => item.id === activeId);

  const isGroupActive = (group: NavItem) =>
    activeId !== null && flattenItems(group.children!).some((item) => item.id === activeId);

  /** A single-LEAF section is a direct link: its header navigates, no chevron. */
  const isDirectLink = (section: NavSection) => section.items.length === 1 && !isGroup(section.items[0]);

  // Opening a section never closes another. Groups keep their own open state,
  // so re-opening a section restores the groups that were open inside it.
  const openSection = (sectionId: string) =>
    setOpen((prev) => (prev.sections.includes(sectionId) ? prev : { ...prev, sections: [...prev.sections, sectionId] }));

  const toggleSection = (sectionId: string) =>
    openSections.includes(sectionId)
      ? setOpen((prev) => ({ ...prev, sections: prev.sections.filter((id) => id !== sectionId) }))
      : openSection(sectionId);

  const toggleGroup = (groupId: string) =>
    setOpen((prev) => ({
      ...prev,
      groups: prev.groups.includes(groupId) ? prev.groups.filter((id) => id !== groupId) : [...prev.groups, groupId],
    }));

  // No expand bookkeeping: the pathname change adds the destination's section
  // and group above.

  // Direct-link sections expand nothing, so they don't count as open here.
  const expandedSections = sections.filter((s) => openSections.includes(s.id) && !isDirectLink(s));
  const showTrail = !collapsed && expandedSections.length > 0;
  // The crumbs name the section you're in when it's open; otherwise the most
  // recently opened one, without group crumbs, so browsing elsewhere doesn't
  // imply you're there.
  const trailSectionId = activeLocation.sectionId && expandedSections.some((s) => s.id === activeLocation.sectionId)
    ? activeLocation.sectionId
    : [...openSections].reverse().find((id) => expandedSections.some((s) => s.id === id)) ?? null;
  const trailSection = trailSectionId ? sections.find((s) => s.id === trailSectionId) ?? null : null;
  const crumbs = trailSection
    ? [trailSection.label, ...(trailSectionId === activeLocation.sectionId ? trail?.groupLabels ?? [] : [])]
    : [];

  // Rows read the shell tokens, not the theme primary, so a tenant's primary
  // (a tenant's Branding primary) never leaks into the menu. Active = inset accent bar + 600 weight, no fill.
  const rowStyle = (active: boolean, tone: 'primary' | 'secondary' | 'muted' = 'secondary'): CSSProperties => ({
    color: active || tone === 'primary' ? shell.textPrimary : tone === 'muted' ? shell.textMuted : shell.textSecondary,
    fontWeight: active ? 600 : undefined,
    boxShadow: active ? `inset 3px 0 0 ${shell.activeAccent}` : undefined,
    '--nl-bg': shell.hoverBg,
    '--nl-hover': shell.hoverBg,
    '--nl-color': shell.textPrimary,
  } as CSSProperties);

  const countBadge = (count: number) => (
    <Badge size="xs" color={shell.activeAccent} autoContrast variant="filled" miw={18}>{count}</Badge>
  );

  /** In the rail a row has no visible label, so it gets a tooltip. */
  const withRailTooltip = (key: string, label: string, link: ReactElement<any>) =>
    collapsed ? (
      <Tooltip key={key} label={label} position="right" withArrow openDelay={200}>
        {link}
      </Tooltip>
    ) : link;

  const chevron = (expanded: boolean, size: number) => (
    <Box component="span" display="inline-flex" style={{ transition: 'transform 200ms', transform: expanded ? 'rotate(180deg)' : undefined }}>
      <Icon lucide={ChevronDown} size={size} />
    </Box>
  );

  /** A navigable leaf. Indent is 48px under a section, 64px under a group. */
  const renderLeaf = (item: NavItem, indent: number) => {
    const active = item.id === activeId;
    const common = {
      active,
      label: item.label,
      rightSection: item.badge ? countBadge(item.badge) : undefined,
      fz: 'sm',
      py: 10,
      pl: indent,
      pr: 16,
      style: rowStyle(active),
    } as const;
    // A real link (href, middle-click, aria-current) rather than a button that navigates.
    return item.disabled ? (
      <NavLink key={item.id} component="button" disabled {...common} />
    ) : (
      <NavLink
        key={item.id}
        component={Link}
        to={item.id}
        onClick={onNavigate}
        aria-current={active ? 'page' : undefined}
        {...common}
      />
    );
  };

  const initials = user?.initials ?? (() => {
    const parts = (user?.name ?? '').split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  })();

  return (
    <Box
      component="aside"
      className={classes.aside}
      w={collapsed ? RAIL_WIDTH : NAV_WIDTH}
      h="100%"
      display="flex"
      bg={shell.bg}
      style={{ flexShrink: 0, flexDirection: 'column' }}
    >
      {/* Logo + app name */}
      <Box p="md" style={{ flexShrink: 0, borderBottom: `1px solid ${shell.border}` }}>
        <Group gap="sm" wrap="nowrap" justify={collapsed ? 'center' : undefined}>
          {logoSrc && (
            <Box w={40} h={40} display="flex" style={{ alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Image src={logoSrc} alt="" w={32} h={32} fit="contain" />
            </Box>
          )}
          {!collapsed && (
            <Box style={{ overflow: 'hidden' }}>
              <Text component="h1" m={0} fz="md" fw={700} c={shell.textPrimary} style={{ whiteSpace: 'nowrap' }}>{title}</Text>
              {subtitle && <Text fz="xs" c={shell.textSecondary} style={{ whiteSpace: 'nowrap' }}>{subtitle}</Text>}
            </Box>
          )}
        </Group>
      </Box>

      {/* Where you are, and the way back out - only while a section is open. At
          the top level the section headers ARE the top level, so a "back" there
          would point at where you already stand. */}
      {showTrail && (
        <Box style={{ flexShrink: 0, borderBottom: `1px solid ${shell.border}` }}>
          <UnstyledButton
            onClick={() => setOpen((prev) => ({ ...prev, sections: [] }))}
            w="100%"
            px="md"
            pt={8}
            pb={2}
            c={shell.textSecondary}
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <Icon lucide={ChevronLeft} size={14} />
            <Text component="span" fz="xs">All sections</Text>
          </UnstyledButton>
          <Text m={0} pl={36} pr="md" pb={8} fz="xs" lh={1.25} c={shell.textMuted} truncate>
            {crumbs.join(' › ')}
          </Text>
        </Box>
      )}

      <Stack
        component="nav"
        aria-label="Main navigation"
        data-collapsed={collapsed ? 'true' : undefined}
        gap={0}
        py="md"
        px={8}
        style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
      >
        {sections.map((section) => {
          const sectionActive = isSectionActive(section);
          const sectionExpanded = openSections.includes(section.id);
          const directLink = isDirectLink(section);
          // The accent bar sits on the section header only when its children
          // aren't showing the active row themselves (collapsed, or in the rail).
          const sectionHighlighted =
            (directLink && section.items[0].id === activeId) ||
            (!directLink && sectionActive && (collapsed || !sectionExpanded));

          return (
            <Box key={section.id} mb={8}>
              {withRailTooltip(section.id, section.label, (
                <NavLink
                  // A direct-link section is a real link; any other header toggles its children.
                  {...((directLink
                    ? { component: Link, to: section.items[0].id, 'aria-current': sectionHighlighted ? 'page' : undefined }
                    : { component: 'button' }) as Record<string, unknown>)}
                  className={collapsed ? classes.navLinkRail : undefined}
                  onClick={() => {
                    if (directLink) {
                      onNavigate?.();
                    } else if (collapsed) {
                      // The rail can't show children: open this section and leave rail mode.
                      openSection(section.id);
                      onExpand?.();
                    } else {
                      toggleSection(section.id);
                    }
                  }}
                  aria-label={collapsed ? section.label : undefined}
                  aria-expanded={directLink || collapsed ? undefined : sectionExpanded}
                  aria-controls={directLink || collapsed ? undefined : `${section.id}-panel`}
                  active={sectionHighlighted}
                  leftSection={section.icon}
                  label={collapsed ? undefined : section.label}
                  rightSection={collapsed ? undefined : (
                    <Group gap={8} wrap="nowrap">
                      {section.badge ? countBadge(section.badge) : null}
                      {!directLink && chevron(sectionExpanded, 16)}
                      {directLink && section.alertDot && (
                        <Box component="span" w={8} h={8} bg="red.6" style={{ borderRadius: '50%', flexShrink: 0 }} />
                      )}
                    </Group>
                  )}
                  fz="sm"
                  py={12}
                  px={collapsed ? 0 : 16}
                  style={{
                    ...rowStyle(sectionHighlighted, sectionActive ? 'primary' : 'secondary'),
                    fontWeight: sectionHighlighted ? 600 : 500,
                  }}
                />
              ))}

              {!collapsed && !directLink && sectionExpanded && (
                <Stack id={`${section.id}-panel`} gap={4} mt={4}>
                  {section.items.map((item) => {
                    if (!isGroup(item)) return renderLeaf(item, 48);

                    const groupExpanded = openGroups.includes(item.id);
                    return (
                      <Box key={item.id}>
                        <NavLink
                          component="button"
                          onClick={() => toggleGroup(item.id)}
                          aria-expanded={groupExpanded}
                          label={item.label}
                          rightSection={chevron(groupExpanded, 14)}
                          fz="sm"
                          py={10}
                          pl={48}
                          pr={16}
                          style={rowStyle(false, isGroupActive(item) && !groupExpanded ? 'primary' : 'secondary')}
                        />
                        {groupExpanded && (
                          <Stack gap={4} mt={4}>
                            {item.children!.map((child) => renderLeaf(child, 64))}
                          </Stack>
                        )}
                      </Box>
                    );
                  })}
                </Stack>
              )}
            </Box>
          );
        })}
      </Stack>

      {/* Actions stay out of the tree: a menu holds places, not verbs. */}
      {actions && (
        <Box px={12} py={8} style={{ flexShrink: 0, borderTop: `1px solid ${shell.border}` }}>
          {actions(collapsed)}
        </Box>
      )}

      {/* Identity card: the avatar alone, with a tooltip, in the rail */}
      {user && collapsed && (
        <Group justify="center" p="md" style={{ flexShrink: 0, borderTop: `1px solid ${shell.border}` }}>
          <Tooltip label={user.detail ? `${user.name} - ${user.detail}` : user.name} position="right" withArrow openDelay={200}>
            <Avatar size={32} color={user.color ?? shell.activeAccent} variant="filled" autoContrast>
              {initials}
            </Avatar>
          </Tooltip>
        </Group>
      )}
      {user && !collapsed && (
        <Box p="md" style={{ flexShrink: 0, borderTop: `1px solid ${shell.border}` }}>
          <Group gap="sm" wrap="nowrap">
            <Avatar size={32} color={user.color ?? shell.activeAccent} variant="filled" autoContrast style={{ flexShrink: 0 }}>
              {initials}
            </Avatar>
            <Box style={{ flex: 1, minWidth: 0 }}>
              <Text fz="sm" fw={500} c={shell.textPrimary} truncate>{user.name}</Text>
              {user.email && <Text fz="xs" c={shell.textSecondary} truncate>{user.email}</Text>}
              {user.detail && <Text fz="xs" c={shell.textSecondary} truncate title={user.detailTitle}>{user.detail}</Text>}
            </Box>
          </Group>
        </Box>
      )}
    </Box>
  );
}
