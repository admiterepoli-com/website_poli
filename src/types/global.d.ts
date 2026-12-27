/**
 * Globals shared between inline scripts, legacy pages and the typed modules.
 * Anything put on `window` must be declared here.
 */
import type renderMathInElement from 'katex/contrib/auto-render';
import type { SimulationId } from '../../shared/checkout';
import type { SimulationResultInput } from './firestore';

declare global {
  interface Window {
    /** Google Analytics queue and helper (set by the inline gtag snippet). */
    dataLayer: unknown[];
    gtag: (...args: unknown[]) => void;
    /** Analytics opt-out flag toggled by the cookie consent script. */
    'ga-disable-G-PC1VMXYCRN'?: boolean;

    /** Set in the <head> of a simulation page, before any other script runs. */
    examGateStart?: Date;
    examGateStartLabel?: string;
    simulationId?: SimulationId;
    simulationLabel?: string;
    simulationPrice?: number;

    /** Exposed by the auth module for inline handlers and simulation pages. */
    openModal?: () => void;
    openUpgradeModal?: () => void;
    saveSimulationResult?: (simulationId: string, data: SimulationResultInput) => Promise<void>;

    /** KaTeX auto-render, defined by the `Katex` component. Absent until it has run. */
    renderMathInElement?: typeof renderMathInElement;
  }
}

export {};
