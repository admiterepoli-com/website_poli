/**
 * Content gate of the simulation pages (`#exam-gate` / `#exam-content`) and the timer that unlocks
 * a gate at its start time without a refresh. Extracted from `legacy/firebase-auth.js` (issue #24).
 * The injected HTML is byte-identical to the legacy one; do not reformat the template literals.
 *
 * Both elements start hidden and are shown only by `applyExamGate`. When this module never loads
 * (school network, ad blocker), `src/scripts/gate-fallback.ts` shows an error in the gate instead.
 */
import type { User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';

import type { UserDoc } from '../../types/firestore';
import { hasSimulationAccess } from './access';
import { db } from './app';
import { waitForCheckoutCompletion } from './checkout-wait';
import { errorInfo } from './errors';
import {
  BUY_SIMULATION_ATTR,
  bindSimulationBuyButton,
  isSoldSeparately,
  takeCheckoutReturn,
} from './simulation-checkout';
import { buyStudentPlus } from './student-plus-checkout';
import { watchUserDoc } from './user-doc';

/* Deblocare automată la ora de start, fără refresh manual. Un singur timer activ
   pe pagină — applyExamGate poate fi re-apelat la fiecare schimbare de stare auth.
   setTimeout are un plafon de ~24.8 zile, aşa că îl re-programăm în tranşe. */
const MAX_TIMEOUT_MS = 2147483647;
let gateUnlockTimer: ReturnType<typeof setTimeout> | null = null;

export function stopGateCountdown(): void {
  if (gateUnlockTimer) {
    clearTimeout(gateUnlockTimer);
    gateUnlockTimer = null;
  }
}

/** Runs `onExpire` once `target` is reached (immediately if it already passed). */
export function scheduleGateUnlock(target: Date | number, onExpire: () => void): void {
  stopGateCountdown();
  const diff = Number(target) - Date.now();
  if (diff <= 0) {
    onExpire();
    return;
  }
  gateUnlockTimer = setTimeout(() => scheduleGateUnlock(target, onExpire), Math.min(diff, MAX_TIMEOUT_MS));
}

export type ExamGateBuyAction = 'student-plus' | 'buy-simulation';

export function decideExamGateBuyAction(price: number | null): ExamGateBuyAction {
  return isSoldSeparately(price) ? 'buy-simulation' : 'student-plus';
}

let stopPurchaseWait: (() => void) | null = null;

async function readSimulationAccess(uid: string, simId: string | null): Promise<boolean> {
  const snap = await getDoc(doc(db, 'users', uid));
  const data: UserDoc = snap.exists() ? snap.data() : {};
  return hasSimulationAccess(data, simId);
}

export async function applyExamGate(user: Pick<User, 'uid' | 'email'> | null): Promise<void> {
  stopPurchaseWait?.();
  stopPurchaseWait = null;

  const content = document.getElementById('exam-content');
  const gate = document.getElementById('exam-gate');
  if (!content || !gate) return;

  // Config per pagină (vezi <script> din <head>-ul paginii de simulare)
  const simId = window.simulationId ?? null;
  const simLabel = window.simulationLabel ?? 'Această simulare';
  const isSold = decideExamGateBuyAction(window.simulationPrice ?? null) === 'buy-simulation';

  function studentPlusButton(label: string, className: string): string {
    return `<button class="${className}" data-buy-student-plus>${label}</button>`;
  }

  function buyButton(label: string, className = 'exam-gate-btn'): string {
    return isSold
      ? `<button class="${className}" ${BUY_SIMULATION_ATTR}>${label}</button>`
      : studentPlusButton(label, className);
  }
  const mainBuyButton = buyButton(isSold ? 'Cumpără acces la simulare' : 'Cumpără acces Student Plus');

  function showGate(html: string): void {
    if (!content || !gate) return;
    stopGateCountdown();
    gate.innerHTML = html;
    gate.style.display = '';
    content.style.display = 'none';
    if (simId) bindSimulationBuyButton(gate, simId, user !== null);
    const studentPlusBtn = gate.querySelector<HTMLButtonElement>('[data-buy-student-plus]');
    studentPlusBtn?.addEventListener('click', () => void buyStudentPlus(studentPlusBtn, 'monthly'));
  }

  function showPaymentStatus(title: string, message: string): void {
    showGate(`
      <div class="exam-gate-inner" role="status">
        <div class="exam-gate-icon">🕐</div>
        <h2 class="exam-gate-title">${title}</h2>
        <p class="exam-gate-desc">${message}</p>
      </div>`);
  }

  function showContent(): void {
    if (!content || !gate) return;
    stopGateCountdown();
    content.style.display = '';
    gate.style.display = 'none';
    if (window.renderMathInElement) window.renderMathInElement(content);
  }

  if (user && simId && takeCheckoutReturn()) {
    showPaymentStatus('Confirmăm plata…', 'Simularea se deschide aici în câteva secunde.');
    stopPurchaseWait = waitForCheckoutCompletion({
      subscribe: (onData) => watchUserDoc(user.uid, onData),
      isPurchased: (userData) => hasSimulationAccess(userData, simId),
      onPaid: () => void applyExamGate(user),
      onTimeout: () =>
        showPaymentStatus('Plata ta este în curs de procesare', 'Reîncarcă pagina peste câteva momente.'),
    });
    return;
  }

  // Înainte de ora de start → blocat pentru toată lumea. Ora vine din fișierul de date al
  // simulării (ExamLayout o scrie în <head>); fără ea nu există fază de „nu a început” (#137).
  const examStart = window.examGateStart;
  const startLabel = window.examGateStartLabel ?? '';
  if (examStart && new Date() < examStart) {
    const isOwned =
      isSold && user !== null && (await readSimulationAccess(user.uid, simId).catch(() => false));
    const purchase = isOwned
      ? { hint: 'Ești înscris la această simulare. O poți începe de la ora de start.', button: '' }
      : { hint: 'Cumpără acum accesul pentru a intra imediat după start.', button: mainBuyButton };
    showGate(`
      <div class="exam-gate-inner">
        <div class="exam-gate-icon">🕐</div>
        <h2 class="exam-gate-title">Simularea nu a început încă</h2>
        <p class="exam-gate-desc">${simLabel} se deschide pe <strong>${startLabel}</strong>.<br>${purchase.hint}</p>
        ${purchase.button}
      </div>`);
    // La ora de start re-rulăm gate-ul: cine are acces intră fără refresh.
    scheduleGateUnlock(examStart, () => applyExamGate(user));
    return;
  }

  // După start → verificare membership
  if (!user) {
    showGate(`
      <div class="exam-gate-inner">
        <div class="exam-gate-icon">🔒</div>
        <h2 class="exam-gate-title">Acces restricționat</h2>
        <p class="exam-gate-desc">Această simulare este disponibilă membrilor <strong>Student Plus</strong> sau celor care au cumpărat accesul separat.<br>Autentifică-te dacă ai deja acces.</p>
        <div class="exam-gate-actions">
          <button class="exam-gate-btn" onclick="openModal()">Autentifică-te</button>
          ${buyButton('Cumpără acces', 'exam-gate-btn exam-gate-btn-outline')}
        </div>
      </div>`);
    return;
  }

  try {
    if (await readSimulationAccess(user.uid, simId)) {
      showContent();
    } else {
      showGate(`
        <div class="exam-gate-inner">
          <div class="exam-gate-icon">🔒</div>
          <h2 class="exam-gate-title">Acces restricționat</h2>
          <p class="exam-gate-desc">${simLabel} este inclusă în abonamentul <strong>Student Plus</strong> sau poate fi cumpărată separat, cu acces permanent.</p>
               <div class="exam-gate-actions">
                 ${mainBuyButton}
                 ${isSold ? studentPlusButton('Vezi Student Plus', 'exam-gate-btn exam-gate-btn-outline') : ''}
               </div>
        </div>`);
    }
  } catch (e) {
    console.warn('[Gate] Nu s-a putut verifica statusul:', errorInfo(e).message);
    showContent();
  }
}
