/**
 * Sliding pill that follows the hovered link in the desktop nav (pages with `.lp-body`).
 *
 * The script only reports where the hovered link sits, as `--nav-cursor-x` and
 * `--nav-cursor-w` on the pill, in the nav's own (unscaled) pixels; the CSS
 * (14-navbar-size.css) adds `--nav-cursor-pad-x` on both sides. The position is
 * measured again whenever the nav changes size (fonts loading, window resize,
 * the tablet font clamp), so the pill never goes stale while a link is hovered.
 */
export function initNavCursor(): void {
  const cursor = document.getElementById('nav-cursor');
  const nav = document.querySelector<HTMLElement>('.lp-body nav');
  if (!cursor || !nav) return;

  let active: HTMLAnchorElement | null = null;

  const place = (link: HTMLAnchorElement): void => {
    const navRect = nav.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    // `header.scrolled nav` is scaled to 0.95: screen pixels → the nav's own pixels.
    // Read the scale from the transform, not from offsetWidth (rounded to whole pixels).
    const transform = getComputedStyle(nav).transform;
    const scale = transform && transform !== 'none' ? new DOMMatrix(transform).a || 1 : 1;
    const x = (linkRect.left - navRect.left) / scale - nav.clientLeft;
    cursor.style.setProperty('--nav-cursor-x', `${x}px`);
    cursor.style.setProperty('--nav-cursor-w', `${linkRect.width / scale}px`);
  };

  nav.querySelectorAll<HTMLAnchorElement>('ul a').forEach((link) => {
    link.addEventListener('mouseenter', () => {
      active = link;
      place(link);
      cursor.style.opacity = '1';
    });
  });

  nav.addEventListener('mouseleave', () => {
    active = null;
    cursor.style.opacity = '0';
  });

  const refresh = (): void => {
    if (active) place(active);
  };
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(refresh);
    observer.observe(nav);
    nav.querySelectorAll('ul').forEach((ul) => observer.observe(ul));
  }
  window.addEventListener('resize', refresh, { passive: true });
  void document.fonts.ready.then(refresh);
}
