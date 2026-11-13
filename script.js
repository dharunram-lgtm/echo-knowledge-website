/**
 * ECHO Knowledge — Official Website Interactive Features
 * Lightweight, accessible, zero-dependency vanilla JavaScript.
 */

document.addEventListener('DOMContentLoaded', () => {
  // 1. Mobile Navigation Menu Toggle
  const mobileToggle = document.getElementById('mobileToggle');
  const mobileMenu = document.getElementById('mobileMenu');

  if (mobileToggle && mobileMenu) {
    mobileToggle.addEventListener('click', () => {
      const isExpanded = mobileToggle.getAttribute('aria-expanded') === 'true';
      mobileToggle.setAttribute('aria-expanded', String(!isExpanded));
      mobileMenu.classList.toggle('open');
    });

    // Close menu when clicking navigation links
    const mobileLinks = mobileMenu.querySelectorAll('a');
    const closeMobileMenu = () => {
      mobileMenu.classList.remove('open');
      mobileToggle.setAttribute('aria-expanded', 'false');
    };

    mobileLinks.forEach(link => {
      link.addEventListener('click', closeMobileMenu);
    });

    // Close the mobile menu with Escape and return focus to the toggle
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

      // Optional: close other FAQ items for a clean single-open behavior
      document.querySelectorAll('.faq-item').forEach(item => {
        if (item !== parentItem) {
          item.classList.remove('open');
          const itemBtn = item.querySelector('.faq-question');
          if (itemBtn) itemBtn.setAttribute('aria-expanded', 'false');
        }
      });

      // Toggle current
      button.setAttribute('aria-expanded', String(!isExpanded));
      if (parentItem) {
        parentItem.classList.toggle('open', !isExpanded);
      }
    });
  });

  // 4. Smooth Anchor Scrolling Offset Adjustment for Sticky Nav
  const NAV_OFFSET = 64 + 16;

  const getHashTarget = (hash) => {
    if (!hash || hash === '#') return null;
    try {
      return document.querySelector(hash);
    } catch (error) {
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

      // Add a history entry only when the fragment actually changes, so
      // repeated clicks do not stack duplicate back-button steps.
      if (window.history.pushState && window.location.hash !== targetId) {
        window.history.pushState(null, '', targetId);
      }

      const targetElement = getHashTarget(targetId);
      targetElement.setAttribute('tabindex', '-1');
      targetElement.focus({ preventScroll: true });
    });
  });

  // Keep the visible section in sync with browser Back/Forward navigation.
  window.addEventListener('hashchange', () => {
    if (window.location.hash) {
      scrollToHashTarget(window.location.hash);
    } else {
      // Returning to the entry without a fragment should restore the top.
      window.scrollTo({
        top: 0,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
      });
    }
  });

  // Respect deep links on first load, compensating for the sticky nav offset.
  if (window.location.hash) {
    requestAnimationFrame(() => scrollToHashTarget(window.location.hash, 'auto'));
    window.addEventListener('load', () => scrollToHashTarget(window.location.hash, 'auto'));
  }
});
