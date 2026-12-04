// Icons for the Routed Operations home page cards and side menu. Lucide for UI glyphs,
// Tabler for transport and logistics (brand rule), all through the shared Icon wrapper
// (stroke 1.25). Decorative only: every icon is aria-hidden and the card's own text is
// its accessible name.
import {
  ArrowRight, Calculator, Calendar, FileUp, Headset, House, ListChecks, MessageSquare,
  Repeat, SlidersHorizontal, TriangleAlert, Users, Wrench,
  type LucideIcon,
} from 'lucide-react';
import {
  IconBox, IconMap, IconPlane, IconPolygon, IconPrinter, IconRoute, IconScan, IconTruck,
} from '@tabler/icons-react';
import { Icon, type TablerIcon } from './icon/Icon';
import styles from './RoIcon.module.css';

export type RoIconName =
  | 'route' | 'plane' | 'scan' | 'print' | 'headset'
  | 'repeat' | 'calendar' | 'sliders' | 'users' | 'polygon'
  | 'upload' | 'map' | 'calculator' | 'checklist'
  | 'home' | 'tools' | 'box' | 'truck' | 'alert' | 'arrow' | 'message';

type Glyph = { lucide: LucideIcon; tabler?: undefined } | { tabler: TablerIcon; lucide?: undefined };

const GLYPHS: Record<RoIconName, Glyph> = {
  message: { lucide: MessageSquare },
  route: { tabler: IconRoute },
  plane: { tabler: IconPlane },
  scan: { tabler: IconScan },
  print: { tabler: IconPrinter },
  headset: { lucide: Headset },
  repeat: { lucide: Repeat },
  calendar: { lucide: Calendar },
  sliders: { lucide: SlidersHorizontal },
  users: { lucide: Users },
  polygon: { tabler: IconPolygon },
  upload: { lucide: FileUp },
  map: { tabler: IconMap },
  calculator: { lucide: Calculator },
  checklist: { lucide: ListChecks },
  home: { lucide: House },
  tools: { lucide: Wrench },
  box: { tabler: IconBox },
  truck: { tabler: IconTruck },
  arrow: { lucide: ArrowRight },
  alert: { lucide: TriangleAlert },
};

/** Class for a card-header glyph (20px). */
export const PANEL_ICON_CLASS = styles.panelIcon;

export function RoIcon({ name, className = styles.icon }: { name: RoIconName; className?: string }) {
  const glyph = GLYPHS[name];
  return <Icon {...glyph} className={className} aria-hidden />;
}
