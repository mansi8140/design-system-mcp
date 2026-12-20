import type * as React from 'react';

/** Shared library component, re-exported for convenience. */
export { Spinner } from '@primer/react';

/** How the fare is presented in a list of results. */
export type FareCardEmphasis = 'standard' | 'lowest' | 'selected';

export interface FareCardProps {
  /** Name of the fare, such as "Flexible". */
  fareName: string;
  /** Total price, already formatted for the traveler's locale. */
  price: string;
  /**
   * How the card stands out from the other fares.
   * @default 'standard'
   */
  emphasis?: FareCardEmphasis;
  /** Whether the fare can be refunded. Shown as text, never by color alone. */
  refundable?: boolean;
  /** Called when the traveler chooses this fare. */
  onSelect?: () => void;
}

/** One bookable fare, with its price and conditions. */
export declare function FareCard(props: FareCardProps): React.JSX.Element;
