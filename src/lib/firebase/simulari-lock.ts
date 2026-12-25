/**
 * Locks of the paid simulations listed in the archive on `simulari.html`: the badge next to the
 * block title and the card that replaces the links of its dropdown. Extracted from
 * `legacy/firebase-auth.js` (issue #25). The injected HTML is byte-identical to the legacy one; do
 * not reformat the template literals.
 */
import type { User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';

import { PAID_SIMULATION_OFFERS } from '../../data/offers';
import type { PaidSimulationId, UserDoc } from '../../types/firestore';
import { hasSimulationAccess } from './access';
import { db } from './app';
import { scheduleGateUnlock } from './exam-gate';
import { errorInfo } from './errors';
import { BUY_SIMULATION_ATTR, bindSimulationBuyButton, isSoldSeparately } from './simulation-checkout';

type GateUser = Pick<User, 'uid' | 'email'>;

/** One paid simulation of the archive. */
export interface PaidSimulationConfig {
  /** `id` of the block header on `simulari.html`. */
  headerId: string;
  /** `id` of the dropdown that holds the block's `.sub-links`. */
  dropdownId: string;
  /** `purchasedSimulations` entry. */
  simId: PaidSimulationId;
  /** Name used in the lock card, e.g. `Simularea #4`. */
  label: string;
  /** Price of the separate purchase in RON; `null` = only through the upgrade modal. */
  price: number | null;
  /**
   * Simulation not opened yet: until then the entry is locked for everyone, payers included.
   * The "not started yet" card shows it as Bucharest time (`21 iulie, ora 17:00`).
   */
  unlocksAtTimestamp?: Date;
}

/** A configured simulation whose header and dropdown exist on the current page. */
export interface SimulariBlock extends PaidSimulationConfig {
  header: HTMLElement;
  dropdown: HTMLElement;
}

/** Markup of each dropdown before the first lock was rendered (legacy: `dropdown._originalHTML`). */
const originalDropdownHTML = new WeakMap<HTMLElement, string>();

/* ── Gate blocuri simulări plătite pe simulari.html ──────────── */

// Simulările plătite listate în arhivă. `simId` = intrarea din purchasedSimulations.
// `unlocksAtTimestamp` (opţional) = simulare încă nedeschisă: intrarea apare în arhivă, dar
// cu lăcăt pentru toată lumea, inclusiv plătitori. Dacă se pune, se ia din
// PAID_SIMULATION_OFFERS[simId].startsAt (src/data/offers.ts), ca la gate şi barem.
// `label` şi `price` vin tot de acolo (sursa unică, #144).
export const PAID_SIMULATIONS: readonly PaidSimulationConfig[] = [
  {
    headerId: 'sim3-header',
    dropdownId: 'dropdown-arhiva-sim-3',
    simId: 'simulare_09_05',
    label: PAID_SIMULATION_OFFERS.simulare_09_05.label,
    price: PAID_SIMULATION_OFFERS.simulare_09_05.price,
  },
  {
    headerId: 'sim4-header',
    dropdownId: 'dropdown-arhiva-sim-4',
    simId: 'simulare-21-07',
    label: PAID_SIMULATION_OFFERS['simulare-21-07'].label,
    price: PAID_SIMULATION_OFFERS['simulare-21-07'].price,
  },
];

/** Unlock time as the lock card shows it, in Bucharest time: `21 iulie, ora 17:00`. */
export function formatUnlockLabel(at: Date): string {
  const parts = new Intl.DateTimeFormat('ro-RO', {
    timeZone: 'Europe/Bucharest',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')} ${part('month')}, ora ${part('hour')}:${part('minute')}`;
}

export type SimulariLockAction = 'none' | 'upgrade' | 'buy-simulation';

export function decideSimulariLockAction(price: number | null, isPaid: boolean): SimulariLockAction {
  if (isPaid) return 'none';
  return isSoldSeparately(price) ? 'buy-simulation' : 'upgrade';
}

export async function applySimulariPaidLinks(user: GateUser | null): Promise<void> {
  const blocks: SimulariBlock[] = [];
  for (const cfg of PAID_SIMULATIONS) {
    const header = document.getElementById(cfg.headerId);
    const dropdown = document.getElementById(cfg.dropdownId);
    if (header && dropdown) blocks.push({ ...cfg, header, dropdown });
  }

  if (!blocks.length) return;

  let data: UserDoc | null = null;
  let fetchFailed = false;

  if (user) {
    try {
      const snap = await getDoc(doc(db, 'users', user.uid));
      data = snap.exists() ? snap.data() : {};
    } catch (e) {
      console.warn('[SimulariGate] Nu s-a putut verifica statusul:', errorInfo(e).message);
      fetchFailed = true;
    }
  }

  for (const block of blocks) {
    // fail-open: dacă citirea din Firestore crapă, nu blocăm userul autentificat
    const isPaid = fetchFailed || (!!data && hasSimulationAccess(data, block.simId));
    applySimulariLock(block, user, isPaid);
  }
}

export function applySimulariLock(block: SimulariBlock, user: GateUser | null, isPaid: boolean): void {
  const { header, dropdown, simId, label, price, unlocksAtTimestamp } = block;

  let originalHTML = originalDropdownHTML.get(dropdown);
  if (!originalHTML) {
    originalHTML = dropdown.innerHTML;
    originalDropdownHTML.set(dropdown, originalHTML);
  }

  // Fiecare randare porneşte de la markup-ul original. Altfel, odată înlocuit
  // dropdown-ul, `.sub-links` dispare şi nu mai putem comuta între stări — iar
  // la ora de start chiar trebuie să comutăm (aşteptare → cumpără / linkuri).
  dropdown.innerHTML = originalHTML;
  header.querySelector('.sim-lock-badge')?.remove();

  // Înainte de start intrarea se vede în arhivă, dar închisă pentru toată lumea:
  // linkurile de barem/rezolvare n-au ce căuta la îndemână cât timp simularea
  // nu a început. Acelaşi prag ca gate-ul paginii de simulare.
  const beforeStart = !!unlocksAtTimestamp && new Date() < unlocksAtTimestamp;

  if (isPaid && !beforeStart) return;

  const strong = header.querySelector('strong');
  if (strong) {
    const badge = document.createElement('span');
    badge.className = 'sim-lock-badge';
    badge.style.cssText = 'margin-left:0.6rem;font-size:1rem;opacity:0.8;vertical-align:middle;';
    badge.textContent = beforeStart ? '🕐' : '🔒';
    strong.appendChild(badge);
  }

  const subLinks = dropdown.querySelector('.sub-links');
  if (!subLinks) return;

  const buyTrigger =
    decideSimulariLockAction(price, isPaid) === 'buy-simulation'
      ? BUY_SIMULATION_ATTR
      : 'onclick="openUpgradeModal()"';
  const buyBtn = `<button ${buyTrigger} style="font-family:inherit;padding:0.6rem 1.4rem;background:var(--accent2);color:#fff;border:none;border-radius:8px;font-weight:600;font-size:0.95rem;cursor:pointer;">
        Cumpără acces
       </button>`;

  const authButtons = user
    ? buyBtn
    : `<div style="display:flex;gap:0.75rem;flex-wrap:wrap;justify-content:center;">
        <button onclick="openModal()" style="font-family:inherit;padding:0.6rem 1.4rem;background:var(--accent);color:#fff;border:none;border-radius:8px;font-weight:600;font-size:0.95rem;cursor:pointer;">
          Autentifică-te
        </button>
        ${buyBtn}
      </div>`;

  const card = (icon: string, title: string, desc: string, actions: string): string =>
    `<div style="display:flex;flex-direction:column;align-items:center;gap:1rem;padding:2rem 1.5rem;text-align:center;">
      <div style="font-size:2.5rem;line-height:1;">${icon}</div>
      <h3 style="margin:0;color:#fff;font-size:1.15rem;">${title}</h3>
      <p style="margin:0;color:var(--muted);font-size:0.95rem;max-width:280px;line-height:1.5;">${desc}</p>
      ${actions}
    </div>`;

  if (unlocksAtTimestamp && beforeStart) {
    subLinks.outerHTML = card(
      '🕐',
      'Nu a început încă',
      `${label} se deschide pe <strong style="color:#C3D5F0;">${formatUnlockLabel(unlocksAtTimestamp)}</strong>. Subiectul, baremul şi rezolvarea apar aici în acel moment.`,
      isPaid
        ? `<span style="padding:0.6rem 1.4rem;color:var(--accent3);font-weight:600;font-size:0.95rem;">Ai deja acces ✓</span>`
        : authButtons,
    );
    bindSimulationBuyButton(dropdown, simId, user !== null);
    // La ora de start re-randăm: plătitorii primesc linkurile fără refresh.
    scheduleGateUnlock(unlocksAtTimestamp, () => applySimulariPaidLinks(user));
    return;
  }

  subLinks.outerHTML = card(
    '🔒',
    'Acces restricționat',
    `${label} este disponibilă membrilor <strong style="color:#C3D5F0;">Student Plus</strong> sau prin cumpărare separată.`,
    authButtons,
  );
  bindSimulationBuyButton(dropdown, simId, user !== null);
}
