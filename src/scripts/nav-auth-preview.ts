/**
 * Shows the remembered avatar instead of "Sign Up" before the first paint. Inlined as a classic
 * script right after the header; `injectNavButton` later replaces the preview with the real button.
 */
(() => {
  let initials: string | null;
  try {
    initials = localStorage.getItem('nav_user_initials');
  } catch {
    return;
  }
  const anchor = document.querySelector('.nav-header-actions') || document.querySelector('header');
  if (!initials || !anchor) return;

  const signup = document.getElementById('header-signup-btn');
  if (signup) signup.style.display = 'none';

  const avatar = document.createElement('button');
  avatar.className = 'nav-auth-pill auth-logged-in';
  avatar.textContent = initials;

  const wrapper = document.createElement('div');
  wrapper.id = 'nav-auth-wrapper';
  wrapper.style.display = 'flex';
  wrapper.appendChild(avatar);
  anchor.appendChild(wrapper);
})();
