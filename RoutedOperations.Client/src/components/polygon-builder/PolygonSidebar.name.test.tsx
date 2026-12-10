import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test/renderWithProviders';
import { PolygonSidebar, type PolygonSidebarProps } from './PolygonSidebar';
import classes from './PolygonSidebar.module.css';
import type { BulkPolygon } from '../../services/bulkPolygonService';

// Shared-border spec 3.3 (Marcus, 9 Dec 2026): a long corridor name was cut
// off on one line ("Tirua to Putaruru C..."), so it was hard to find. The
// list name now wraps to two lines before clamping, and its tooltip still
// carries the full name.

const NAME = 'Tirua to Putaruru Corridor via Lichfield'; // 40 characters

const poly = {
  polygonId: 1, name: NAME, apps: ['SCHEDULES'], layer: 'Waikato Corridors', points: [],
  zoneNameId: null, zoneMemberships: [], attachedScheduleNames: [], attachedRouteCount: 0,
} as unknown as BulkPolygon;

function props(): PolygonSidebarProps {
  return {
    polygons: [poly], matchingPolygons: [poly], matchingIds: new Set([1]),
    selectedPolygons: new Set(), selectedPolygonList: [], selected: [], zipResults: [],
    prefetchedZones: [], mode: 'view', editingId: null, openCardId: null,
    layerEditing: null, zonePlacing: null, zonePlaceError: null, converting: null,
    zipSearch: '', zipLongLower: 'postcode', zipShortLower: 'postcode', bulkAppsBusy: false,
    commitLayer: vi.fn(), loadZip: vi.fn(), reloadPolygons: vi.fn(), removePolygon: vi.fn(),
    removeSelection: vi.fn(), setAppOnSelected: vi.fn(), setFilters: vi.fn(), setLayerEditing: vi.fn(),
    setOpenCardId: vi.fn(), setSelectedPolygons: vi.fn(), setZipSearch: vi.fn(), setZonePlaceError: vi.fn(),
    setZonePlacing: vi.fn(), showIncludedZipsOnMap: vi.fn(), startEdit: vi.fn(), stopEdit: vi.fn(),
    togglePolygonSelected: vi.fn(), useZipAsStartingShape: vi.fn(), zoomToPolygon: vi.fn(),
  } as unknown as PolygonSidebarProps;
}

describe('PolygonSidebar list name', () => {
  it('renders a 40-character name in full in the two-line clamp, with the full name in the tooltip', () => {
    expect(NAME).toHaveLength(40);
    renderWithProviders(<PolygonSidebar {...props()} />);

    const row = document.querySelector('[data-pb-row-name="1"]') as HTMLElement;
    const name = screen.getByText(NAME);
    expect(row).toContainElement(name);
    expect(classes.c25Name).toBeTruthy();
    expect(name).toHaveClass(classes.c25Name);
    expect(row.getAttribute('title')).toBe(
      `${NAME}\nClick to select this polygon, zoom the map to it and open its card`);
  });
});
