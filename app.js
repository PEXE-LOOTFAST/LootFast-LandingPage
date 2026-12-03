document.documentElement.classList.add('js');

const header = document.querySelector('[data-nav]');
const menu = header?.querySelector('.menu-button');
const navigation = document.querySelector('#navigation');
const navLinks = navigation ? [...navigation.querySelectorAll('a')] : [];

// Mobile menu ---------------------------------------------------------------
function setMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? 'Đóng menu' : 'Mở menu');
  header.classList.toggle('menu-open', open);
}

if (menu) {
  menu.addEventListener('click', () => setMenu(menu.getAttribute('aria-expanded') !== 'true'));
  navLinks.forEach(link => link.addEventListener('click', () => setMenu(false)));

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
      setMenu(false);
      menu.focus();
    }
  });

  document.addEventListener('click', event => {
    if (menu.getAttribute('aria-expanded') === 'true' && !header.contains(event.target)) setMenu(false);
  });

  matchMedia('(min-width: 901px)').addEventListener('change', event => {
    if (event.matches) setMenu(false);
  });
}

// Footer year ----------------------------------------------------------------
const year = document.querySelector('#year');
if (year) year.textContent = new Date().getFullYear();

if ('IntersectionObserver' in window) {
  // Reveal sections once as they enter the viewport.
  const revealObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('visible');
      revealObserver.unobserve(entry.target);
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('.reveal').forEach(el => revealObserver.observe(el));

  // Give the floating nav a shadow once the page has scrolled.
  if (header) {
    const sentinel = document.createElement('div');
    sentinel.setAttribute('aria-hidden', 'true');
    sentinel.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:8px;pointer-events:none';
    document.body.prepend(sentinel);
    new IntersectionObserver(([entry]) => header.classList.toggle('is-scrolled', !entry.isIntersecting)).observe(sentinel);
  }

  // Highlight the section currently being read, in the nav and in a page's table of contents.
  const tocLinks = [...document.querySelectorAll('[data-toc] a')];
  const sectionLinks = [...navLinks, ...tocLinks]
    .filter(link => link.hash && link.pathname === location.pathname && !link.classList.contains('button'));
  const sections = [...new Set(sectionLinks.map(link => document.querySelector(link.hash)).filter(Boolean))];
  const activeObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      sectionLinks.forEach(link => {
        if (link.hash === `#${entry.target.id}`) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      });
    });
  }, { rootMargin: '-45% 0px -50% 0px' });
  sections.forEach(section => activeObserver.observe(section));
} else {
  document.querySelectorAll('.reveal').forEach(el => el.classList.add('visible'));
}
