import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RvBox, RvBoxShellSlot } from './RvBox';

describe('RvBox', () => {
  it('draws its own title bar on its own', () => {
    render(<RvBox title="Events" actions={<button type="button">Act</button>}>body</RvBox>);
    expect(screen.getByText('Events')).toBeInTheDocument();
    expect(screen.getByText('body')).toBeInTheDocument();
  });

  it('inside a shell card leaves the title to the shell and moves its actions into the shell header', () => {
    const slot = document.createElement('div');
    slot.setAttribute('data-testid', 'slot');
    document.body.appendChild(slot);
    render(
      <RvBoxShellSlot.Provider value={{ headerSlot: slot }}>
        <RvBox title="Events" actions={<button type="button">Act</button>}>body</RvBox>
      </RvBoxShellSlot.Provider>,
    );
    expect(screen.queryByText('Events')).not.toBeInTheDocument();
    expect(screen.getByText('body')).toBeInTheDocument();
    expect(slot).toContainElement(screen.getByRole('button', { name: 'Act' }));
  });
});
