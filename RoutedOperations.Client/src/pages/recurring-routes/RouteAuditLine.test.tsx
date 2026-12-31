import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RouteAuditLine } from './RouteAuditLine';
import { tenantDateTime } from '../../lib/tenantDate';

// Part F (D10): the route editor shows who made the route and who last saved
// it, from Routes.CreatedAt / CreatedBy / UpdatedAt / UpdatedBy. An empty
// field is left out rather than shown as a blank or a placeholder, so a
// route nobody has saved since it was made shows the created half only.
const NZ = { isUsTenant: false, timeZone: 'Pacific/Auckland' };
const CREATED = '2026-12-01T20:00:00Z';
const UPDATED = '2026-12-29T21:30:00Z';

describe('RouteAuditLine', () => {
  it('shows all four fields when the route has been saved since it was made', () => {
    render(
      <RouteAuditLine
        createdAt={CREATED} createdBy="kerran@urgent.co.nz"
        updatedAt={UPDATED} updatedBy="steve@urgent.co.nz" {...NZ}
      />,
    );
    const line = screen.getByTestId('route-audit-line');
    expect(line).toHaveTextContent(`Created ${tenantDateTime(CREATED, NZ)} by kerran@urgent.co.nz`);
    expect(line).toHaveTextContent(`Modified ${tenantDateTime(UPDATED, NZ)} by steve@urgent.co.nz`);
  });

  it('leaves out the modified half on a route never saved since creation', () => {
    render(<RouteAuditLine createdAt={CREATED} createdBy="kerran@urgent.co.nz" updatedAt={null} updatedBy={null} {...NZ} />);
    const line = screen.getByTestId('route-audit-line');
    expect(line).toHaveTextContent(`Created ${tenantDateTime(CREATED, NZ)} by kerran@urgent.co.nz`);
    expect(line).not.toHaveTextContent(/Modified|not recorded|unknown/i);
  });

  it('leaves out an empty name without leaving a dangling "by"', () => {
    render(<RouteAuditLine createdAt={CREATED} createdBy="  " updatedAt={UPDATED} updatedBy={null} {...NZ} />);
    const line = screen.getByTestId('route-audit-line');
    expect(line).toHaveTextContent(`Created ${tenantDateTime(CREATED, NZ)}`);
    expect(line).toHaveTextContent(`Modified ${tenantDateTime(UPDATED, NZ)}`);
    expect(line).not.toHaveTextContent(/by/);
  });

  it('renders nothing when every field is empty', () => {
    const { container } = render(<RouteAuditLine createdAt={null} createdBy={null} updatedAt={null} updatedBy={null} {...NZ} />);
    expect(container).toBeEmptyDOMElement();
  });
});
