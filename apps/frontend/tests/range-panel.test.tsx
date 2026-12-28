import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RangePanel } from '../src/features/session/SessionHud';

describe('RangePanel', () => {
  it('asks for a comfortable first repetition instead of showing a target', () => {
    render(
      <RangePanel
        range={{ current: 3, target: 8, best: null, calibrating: true }}
      />,
    );
    expect(screen.getByText(/as far as is comfortable/)).toBeInTheDocument();
    expect(screen.queryByText('target')).not.toBeInTheDocument();
  });

  it('then shows where they are, their target and their best', () => {
    render(
      <RangePanel
        range={{ current: 21, target: 40, best: 50, calibrating: false }}
      />,
    );
    for (const label of ['now', 'target', 'best']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByText(/40/)).toBeInTheDocument();
    expect(screen.getByText(/50/)).toBeInTheDocument();
  });
});
