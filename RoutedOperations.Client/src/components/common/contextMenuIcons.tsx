import type { ReactNode } from 'react';
import {
  ArrowLeftRight, Ban, Calendar, CalendarClock, CalendarPlus, CircleCheck, CircleHelp, CircleMinus,
  CircleOff, CirclePlay, ExternalLink, FlagOff, FlagTriangleRight, Info, LocateFixed, Lock, LockOpen,
  MapPin, Merge, MousePointerClick, PackageCheck, PackageX, Pencil, Plus, Power, Redo2, Route, Send,
  ShieldCheck, Trash2, Truck, Undo2, UserCheck, UserMinus, UserPlus, UserRoundCog, Warehouse,
  ListChecks,
} from 'lucide-react';

const SIZE = 16;
const icon = (C: typeof Ban) => <C size={SIZE} aria-hidden="true" />;

/**
 * Left-hand icon for a context-menu row, chosen by its label, so every menu (cockpit and
 * Route Viewer) gets the DespatchWeb job-list look - a 16px lucide icon before the text.
 * First matching rule wins; labels with no rule render without an icon.
 */
const RULES: [RegExp, ReactNode][] = [
  [/^show on map/i, icon(MapPin)],
  [/^show job/i, icon(MousePointerClick)],
  [/^create run/i, icon(Plus)],
  [/^fix gps/i, icon(LocateFixed)],
  [/^remove from run/i, icon(CircleMinus)],
  [/^un-void/i, icon(Undo2)],
  [/^void/i, icon(Ban)],
  [/^open these times/i, icon(ExternalLink)],
  [/^multi-select/i, icon(ListChecks)],
  [/^edit (group|route) date/i, icon(Calendar)],
  [/^move to another date/i, icon(CalendarClock)],
  [/^select$/i, icon(MousePointerClick)],
  [/^rename/i, icon(Pencil)],
  [/^optimi[sz]e/i, icon(Route)],
  [/^route and lock/i, icon(Lock)],
  [/^merge into/i, icon(Merge)],
  [/^delete/i, icon(Trash2)],
  [/^set as end/i, icon(FlagTriangleRight)],
  [/^clear end/i, icon(FlagOff)],
  [/^set as start/i, icon(CirclePlay)],
  [/^clear start/i, icon(CircleOff)],
  [/^activate/i, icon(Power)],
  [/^transfer/i, icon(ArrowLeftRight)],
  [/^assign/i, icon(UserPlus)],
  [/^send sms/i, icon(Send)],
  [/^move back to/i, icon(Undo2)],
  [/^pickup/i, icon(PackageCheck)],
  [/^missing/i, icon(CircleHelp)],
  [/^complete/i, icon(CircleCheck)],
  [/^mark lost/i, icon(PackageX)],
  [/^make lmc/i, icon(Truck)],
  [/^release/i, icon(LockOpen)],
  [/^book direct redelivery/i, icon(Redo2)],
  [/^return to base/i, icon(Warehouse)],
  [/^top up/i, icon(Plus)],
  [/^create (job|courier) event/i, icon(CalendarPlus)],
  [/^create client intel/i, icon(Info)],
  [/^re-assign/i, icon(UserRoundCog)],
  [/^unassign/i, icon(UserMinus)],
  [/^pre-assign/i, icon(UserCheck)],
  [/^validate route/i, icon(ShieldCheck)],
  [/^(courier|agent|network partner)$/i, icon(UserMinus)],
];

export function iconForMenuLabel(label: string): ReactNode {
  return RULES.find(([re]) => re.test(label.trim()))?.[1] ?? null;
}
