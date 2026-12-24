/**
 * ECHO Knowledge — Official Website Interactive Features
 * Zero-dependency vanilla JavaScript: Theme switcher, navigation, tabs, FAQ,
 * scroll-spy TOC, clipboard copy, and reduced-motion-safe scroll reveal.
 */

document.addEventListener('DOMContentLoaded', () => {
  const THEME_STORAGE_KEY = 'echo-theme';
  const root = document.documentElement;
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  const themeToggleButtons = document.querySelectorAll('[data-theme-toggle]');

  const getPreferredTheme = () => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch (_) {
      // Ignore storage restrictions
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  };

  const applyTheme = (theme, persist = false) => {
    const resolved = theme === 'dark' ? 'dark' : 'light';
    root.setAttribute('data-theme', resolved);

    if (themeMeta) {
      themeMeta.setAttribute('content', resolved === 'dark' ? '#070709' : '#FFFFFF');
    }

    themeToggleButtons.forEach(btn => {
      const nextLabel = resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      btn.setAttribute('aria-label', nextLabel);
      btn.setAttribute('title', nextLabel);
      btn.setAttribute('aria-pressed', String(resolved === 'dark'));
    });

    if (persist) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, resolved);
      } catch (_) {
        // Ignore storage restrictions
      }
    }
  };

  // Sync UI state with initial theme already applied by head script
  applyTheme(root.getAttribute('data-theme') || getPreferredTheme(), false);

  themeToggleButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const current = root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      applyTheme(current === 'dark' ? 'light' : 'dark', true);
    });
  });

  // Follow system preference changes if user hasn't explicitly chosen a theme
  if (window.matchMedia) {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemChange = (e) => {
      try {
        if (!localStorage.getItem(THEME_STORAGE_KEY)) {
          applyTheme(e.matches ? 'dark' : 'light', false);
        }
      } catch (_) {
        applyTheme(e.matches ? 'dark' : 'light', false);
      }
    };
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleSystemChange);
    }
  }

  // 1. Mobile Navigation Menu Toggle
  const mobileToggle = document.getElementById('mobileToggle');
  const mobileMenu = document.getElementById('mobileMenu');

  if (mobileToggle && mobileMenu) {
    const closeMobileMenu = () => {
      mobileMenu.classList.remove('open');
      mobileToggle.setAttribute('aria-expanded', 'false');
    };

    mobileToggle.addEventListener('click', () => {
      const isExpanded = mobileToggle.getAttribute('aria-expanded') === 'true';
      mobileToggle.setAttribute('aria-expanded', String(!isExpanded));
      mobileMenu.classList.toggle('open');
    });

    mobileMenu.querySelectorAll('a').forEach(link => {
      link.addEventListener('click', closeMobileMenu);
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && mobileMenu.classList.contains('open')) {
        closeMobileMenu();
        mobileToggle.focus();
      }
    });
  }

  // 2. Showcase Screenshot Tabs (WAI-ARIA tabs pattern)
  const showcaseTabs = Array.from(document.querySelectorAll('.showcase-tab'));
  const showcasePanels = Array.from(document.querySelectorAll('.showcase-panel'));

  const activateTab = (tab, moveFocus = false) => {
    const targetPanelId = tab.getAttribute('data-target');

    showcaseTabs.forEach(t => {
      const isActive = t === tab;
      t.classList.toggle('active', isActive);
      t.setAttribute('aria-selected', String(isActive));
      t.setAttribute('tabindex', isActive ? '0' : '-1');
    });

    showcasePanels.forEach(panel => {
      panel.classList.toggle('active', panel.id === targetPanelId);
    });

    if (moveFocus) tab.focus();
  };

  showcaseTabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activateTab(tab));

    tab.addEventListener('keydown', (event) => {
      let nextIndex = null;

      if (event.key === 'ArrowRight') {
        nextIndex = (index + 1) % showcaseTabs.length;
      } else if (event.key === 'ArrowLeft') {
        nextIndex = (index - 1 + showcaseTabs.length) % showcaseTabs.length;
      } else if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = showcaseTabs.length - 1;
      }

      if (nextIndex !== null) {
        event.preventDefault();
        activateTab(showcaseTabs[nextIndex], true);
      }
    });
  });

  // 3. Accessible FAQ Accordion
  const faqButtons = document.querySelectorAll('.faq-question');

  faqButtons.forEach(button => {
    button.addEventListener('click', () => {
      const parentItem = button.closest('.faq-item');
      const isExpanded = button.getAttribute('aria-expanded') === 'true';

      document.querySelectorAll('.faq-item').forEach(item => {
        if (item !== parentItem) {
          item.classList.remove('open');
          const itemBtn = item.querySelector('.faq-question');
          if (itemBtn) itemBtn.setAttribute('aria-expanded', 'false');
        }
      });

      button.setAttribute('aria-expanded', String(!isExpanded));
      if (parentItem) {
        parentItem.classList.toggle('open', !isExpanded);
      }
    });
  });

  // 4. Copy Checksum Button
  document.querySelectorAll('[data-copy-text]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy-text');
      if (!text) return;
      const originalLabel = btn.textContent;
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = 'Copied';
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = originalLabel;
          btn.classList.remove('copied');
        }, 1800);
      } catch (_) {
        // Fallback if clipboard API is unavailable
        btn.textContent = 'Select manually';
        setTimeout(() => {
          btn.textContent = originalLabel;
        }, 1800);
      }
    });
  });

  // 5. Sticky Nav Offset Smooth Anchor Scrolling
  const NAV_OFFSET = 64 + 24;

  const getHashTarget = (hash) => {
    if (!hash || hash === '#') return null;
    try {
      return document.querySelector(hash);
    } catch (_) {
      return null;
    }
  };

  const scrollToHashTarget = (hash, behavior) => {
    const targetElement = getHashTarget(hash);
    if (!targetElement) return false;

    const targetPosition = targetElement.getBoundingClientRect().top + window.pageYOffset - NAV_OFFSET;
    window.scrollTo({
      top: targetPosition,
      behavior: behavior || (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth')
    });

    return true;
  };

  document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', function (e) {
      const targetId = this.getAttribute('href');
      if (!scrollToHashTarget(targetId)) return;

      e.preventDefault();

      if (window.history.pushState && window.location.hash !== targetId) {
        window.history.pushState(null, '', targetId);
      }

      const targetElement = getHashTarget(targetId);
      targetElement.setAttribute('tabindex', '-1');
      targetElement.focus({ preventScroll: true });
    });
  });

  window.addEventListener('hashchange', () => {
    if (window.location.hash) {
      scrollToHashTarget(window.location.hash);
    } else {
      window.scrollTo({
        top: 0,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
      });
    }
  });

  if (window.location.hash) {
    requestAnimationFrame(() => scrollToHashTarget(window.location.hash, 'auto'));
    window.addEventListener('load', () => scrollToHashTarget(window.location.hash, 'auto'));
  }

  // 6. Active Scroll-Spy for Documentation & Privacy Sidebar TOC
  const tocLinks = Array.from(document.querySelectorAll('.article-toc a[href^="#"]'));
  if (tocLinks.length > 0 && 'IntersectionObserver' in window) {
    const tocTargets = tocLinks
      .map(link => {
        const id = link.getAttribute('href');
        const el = getHashTarget(id);
        return el ? { link, el } : null;
      })
      .filter(Boolean);

    const setActiveToc = (activeEl) => {
      tocTargets.forEach(({ link, el }) => {
        link.classList.toggle('active', el === activeEl);
      });
    };

    if (tocTargets.length > 0) {
      setActiveToc(tocTargets[0].el);
      const tocObserver = new IntersectionObserver(
        (entries) => {
          const visible = entries.filter(e => e.isIntersecting);
          if (visible.length > 0) {
            visible.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
            setActiveToc(visible[0].target);
          }
        },
        { rootMargin: '-96px 0px -65% 0px', threshold: 0 }
      );
      tocTargets.forEach(({ el }) => tocObserver.observe(el));
    }
  }

  // 7. One-Time Scroll Reveal (Progressive enhancement, reduced-motion safe)
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (!prefersReducedMotion && 'IntersectionObserver' in window) {
    const autoRevealTargets = [
      '.showcase-viewport',
      '.feature-mini-card',
      '.article-toc',
      '.article-body > .callout',
      '.article-body > .data-table-wrap',
      '.article-body > .code-snippet',
      '.page-cta',
      '.changelog-item',
      '.footer-top',
      '.footer-bottom'
    ].join(', ');

    document.querySelectorAll(autoRevealTargets).forEach(el => {
      el.classList.add('reveal');
    });

    const revealElements = document.querySelectorAll('.reveal');
    if (revealElements.length > 0) {
      const staggerMs = parseFloat(getComputedStyle(root).getPropertyValue('--reveal-stagger')) || 70;
      root.classList.add('motion-ready');

      try {
        const revealObserver = new IntersectionObserver(
          (entries, observer) => {
            const entering = entries
              .filter(entry => entry.isIntersecting)
              .sort((a, b) =>
                a.boundingClientRect.top - b.boundingClientRect.top ||
                a.boundingClientRect.left - b.boundingClientRect.left
              );

            entering.forEach((entry, index) => {
              const delay = Math.min(index, 5) * staggerMs;
              entry.target.style.setProperty('--reveal-delay', `${delay}ms`);
              entry.target.classList.add('visible');
              observer.unobserve(entry.target);
            });
          },
          { rootMargin: '0px 0px -40px 0px', threshold: 0.05 }
        );
        revealElements.forEach(el => revealObserver.observe(el));
      } catch (_) {
        root.classList.remove('motion-ready');
        revealElements.forEach(el => el.classList.add('visible'));
      }
    }
  } else {
    document.querySelectorAll('.reveal').forEach(el => el.classList.add('visible'));
  }
});
