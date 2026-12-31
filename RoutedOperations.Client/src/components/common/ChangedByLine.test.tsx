import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChangedByLine } from './ChangedByLine';
import { tenantDateTime } from '../../lib/tenantDate';

// Part F (D6): the line tells an operator who last changed a schedule, bundle
// or zone group. A wrong line is worse than none, so with no ModifiedBy it
// shows nothing at all: no created date passed off as a change, no
// "not recorded", no empty gap.
const NZ = { isUsTenant: false, timeZone: 'Pacific/Auckland' };
const WHEN = '2026-12-29T21:30:00Z';

describe('ChangedByLine', () => {
  it('names the person and the tenant-local time when both are known', () => {
    render(<ChangedByLine modifiedDate={WHEN} modifiedBy={501} modifiedByName="Ann Smith" {...NZ} />);
    expect(screen.getByTestId('changed-by-line')).toHaveTextContent(
      `Changed by Ann Smith on ${tenantDateTime(WHEN, NZ)}`,
    );
    // 21:30 UTC is 10:30 the next morning in Auckland.
    expect(screen.getByTestId('changed-by-line')).toHaveTextContent('30/12/2026');
  });

  it('shows the date alone when the contact cannot be named', () => {
    render(<ChangedByLine modifiedDate={WHEN} modifiedBy={999} modifiedByName={null} {...NZ} />);
    const line = screen.getByTestId('changed-by-line');
    expect(line).toHaveTextContent(`Changed on ${tenantDateTime(WHEN, NZ)}`);
    expect(line).not.toHaveTextContent(/by|unknown/i);
  });

  it.each([null, undefined, 0])('renders nothing when ModifiedBy is %s', (modifiedBy) => {
    const { container } = render(
      <ChangedByLine modifiedDate={WHEN} modifiedBy={modifiedBy} modifiedByName="Ann Smith" {...NZ} />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('changed-by-line')).toBeNull();
  });

  it('takes a test id so each list can be told apart', () => {
    render(<ChangedByLine testId="bundle-changed-by" modifiedDate={WHEN} modifiedBy={501} modifiedByName="Ann" {...NZ} />);
    expect(screen.getByTestId('bundle-changed-by')).toHaveTextContent('Changed by Ann');
  });
});
