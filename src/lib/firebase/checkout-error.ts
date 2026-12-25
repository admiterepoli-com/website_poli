export function clearCheckoutError(button: HTMLButtonElement): void {
  button.parentElement?.querySelector('.checkout-error')?.remove();
}

export function showCheckoutError(button: HTMLButtonElement, message: string): void {
  const box = document.createElement('div');
  box.className = 'auth-error checkout-error visible';
  box.setAttribute('role', 'alert');
  box.textContent = message;
  button.after(box);
}
